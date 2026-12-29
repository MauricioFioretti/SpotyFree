// Envoltorio de IndexedDB con promesas. Todo error sale con un mensaje en español que se puede mostrar.

const DB_NAME = 'spotyfree';

// La migración N lleva la base de la versión N a la N+1.
// Una vez publicada no se edita: para cambiar el esquema se agrega otra al final.
const MIGRATIONS = [
  (db) => {
    db.createObjectStore('playlists', { keyPath: 'id' });
    db.createObjectStore('likes', { keyPath: 'id' });
    db.createObjectStore('history', { keyPath: 'seq', autoIncrement: true });
    db.createObjectStore('downloads', { keyPath: 'id' });
    // La clave es el id del tema y el valor es el Blob.
    db.createObjectStore('blobs');
    db.createObjectStore('artwork');
  },
];
const DB_VERSION = MIGRATIONS.length;
const MAX_ATTEMPTS = 3;

const MESSAGES = {
  QuotaExceededError: 'No queda espacio para guardar. Borrá algunas descargas o liberá espacio en el equipo.',
  VersionError: 'La aplicación se actualizó en otra ventana. Cerrá esta y volvé a abrirla.',
  SecurityError: 'El navegador tiene bloqueado el almacenamiento, así que no se puede guardar nada.',
  // Safari no admite archivos dentro de IndexedDB en una ventana privada.
  DataCloneError: 'El navegador no pudo guardar el archivo. Si es una ventana privada, probá en una normal.',
};
const GENERIC_MESSAGE = 'No se pudo usar el almacenamiento del navegador. Cerrá la aplicación y volvé a abrirla.';

function explain(error) {
  if (!(error instanceof DOMException)) return error;
  const friendly = new Error(MESSAGES[error.name] ?? GENERIC_MESSAGE, { cause: error });
  friendly.name = error.name;
  return friendly;
}

// Safari corta la conexión al volver de segundo plano; con una conexión nueva se puede seguir.
const isConnectionLost = (error) =>
  ['InvalidStateError', 'UnknownError', 'AbortError'].includes(error?.name);

let connection = null; // promesa de IDBDatabase

function open() {
  if (connection) return connection;
  const opening = new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new DOMException('No hay IndexedDB', 'SecurityError'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = (event) => {
      for (let version = event.oldVersion; version < DB_VERSION; version++) {
        MIGRATIONS[version](request.result, request.transaction);
      }
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const forget = () => {
        if (connection === opening) connection = null;
      };
      // Otra ventana quiere actualizar la base: hay que soltarla para no trabarla.
      db.onversionchange = () => {
        forget();
        db.close();
      };
      db.onclose = forget;
      resolve(db);
    };
  });
  connection = opening;
  opening.catch(() => {
    if (connection === opening) connection = null;
  });
  return opening;
}

function runOnce(db, stores, mode, work) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let result;
    let failure = null;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(failure ?? tx.error ?? new DOMException('Transacción interrumpida', 'AbortError'));
    // La función async convierte también las excepciones inmediatas en un rechazo.
    (async () => work((name) => tx.objectStore(name)))().then(
      (value) => { result = value; },
      (error) => {
        failure = error;
        try {
          tx.abort();
        } catch {
          reject(error); // la transacción ya había terminado
        }
      },
    );
  });
}

/**
 * Ejecuta `work` dentro de una única transacción: se guarda todo o nada.
 * `work` recibe una función que da el almacén por nombre. Solo puede esperar pedidos de esta base
 * (con `requestResult`) y puede ejecutarse de nuevo si se corta la conexión.
 */
export async function transaction(stores, mode, work) {
  for (let attempt = 1; ; attempt++) {
    let opening;
    try {
      opening = open();
      return await runOnce(await opening, stores, mode, work);
    } catch (error) {
      if (attempt >= MAX_ATTEMPTS || !isConnectionLost(error)) throw explain(error);
      if (connection === opening) {
        connection = null;
        opening.then((db) => db.close(), () => {});
      }
    }
  }
}

export function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Devuelve undefined si no existe. */
export const get = (store, key) =>
  transaction(store, 'readonly', (open) => requestResult(open(store).get(key)));

export const getAll = (store) =>
  transaction(store, 'readonly', (open) => requestResult(open(store).getAll()));

/** `key` solo hace falta en los almacenes sin clave propia: blobs y artwork. */
export const put = (store, value, key) =>
  transaction(store, 'readwrite', (open) => { open(store).put(value, key); });

export const del = (store, key) =>
  transaction(store, 'readwrite', (open) => { open(store).delete(key); });

export const clear = (store) =>
  transaction(store, 'readwrite', (open) => { open(store).clear(); });
