// Descargas: cola, copia para escuchar sin conexión y archivos propios.

import * as db from './db.js';
import { getSetting } from './settings.js';
import { isIOS } from './platform.js';
import { rankFormats } from '../sources/index.js';
import { readTags } from '../sources/local.js';

const MAX_PARALLEL = 2;
const PART_BYTES = 4 * 1024 * 1024;
const HEAD_BYTES = 4096;
const RESPONSE_MS = 20_000;      // archive.org contesta en 1 o 2 s, pero a veces deja un pedido sin respuesta
const STALL_MS = 30_000;         // sin recibir nada durante este tiempo, se da por cortada
const OFFLINE_CHECK_MS = 30_000;
const RETRY_DELAYS = [1, 2, 4, 8, 15, 30, 30].map((seconds) => seconds * 1000);
const MAX_FAILURES_AT_START = 3; // si todavía no llegó nada, el problema suele ser del servidor
const EVENT_INTERVAL_MS = 200;
const MAX_ARTWORK_BYTES = 10 * 1024 * 1024;
const STORES = ['downloads', 'blobs', 'artwork'];

// ---- Reconocimiento de audio ----

const KINDS = {
  flac: { mime: 'audio/flac', ext: 'flac', label: 'FLAC', lossless: true },
  wav: { mime: 'audio/wav', ext: 'wav', label: 'WAV', lossless: true },
  aiff: { mime: 'audio/aiff', ext: 'aiff', label: 'AIFF', lossless: true },
  mp3: { mime: 'audio/mpeg', ext: 'mp3', label: 'MP3', lossless: false },
  aac: { mime: 'audio/aac', ext: 'aac', label: 'AAC', lossless: false },
  mp4: { mime: 'audio/mp4', ext: 'm4a', label: 'M4A', lossless: false },
  ogg: { mime: 'audio/ogg', ext: 'ogg', label: 'OGG', lossless: false },
};

/** Tipo de audio según un tipo MIME o una extensión. */
function kindFromName(name = '') {
  if (/flac/i.test(name)) return 'flac';
  if (/mpeg|mp3/i.test(name)) return 'mp3';
  if (/ogg|oga|opus|vorbis/i.test(name)) return 'ogg';
  if (/wav/i.test(name)) return 'wav';
  if (/aif/i.test(name)) return 'aiff';
  if (/mp4|m4a|alac/i.test(name)) return 'mp4';
  if (/aac/i.test(name)) return 'aac';
  return null;
}

/** Tipo de audio según los primeros bytes ('id3' si solo se ve la etiqueta), o null si no es audio. */
function sniffAudio(bytes) {
  const has = (offset, text) => [...text].every((char, i) => bytes[offset + i] === char.charCodeAt(0));
  if (has(0, 'fLaC')) return 'flac';
  if (has(0, 'ID3')) return 'id3';
  if (has(0, 'OggS')) return 'ogg';
  if (has(0, 'RIFF') && has(8, 'WAVE')) return 'wav';
  if (has(0, 'FORM') && (has(8, 'AIFF') || has(8, 'AIFC'))) return 'aiff';
  if (has(4, 'ftyp')) return 'mp4';

  // Trama MP3 o AAC, que puede venir después de un relleno en cero.
  const start = bytes.findIndex((byte) => byte !== 0);
  if (start < 0 || bytes[start] !== 0xff) return null;
  const second = bytes[start + 1];
  const third = bytes[start + 2];
  if ((second & 0xf6) === 0xf0) return 'aac';
  const validSync = (second & 0xe0) === 0xe0;
  const version = (second >> 3) & 3;
  const layer = (second >> 1) & 3;
  const validRates = (third >> 4) !== 15 && ((third >> 2) & 3) !== 3;
  return validSync && version !== 1 && (layer === 1 || layer === 2) && validRates ? 'mp3' : null;
}

/** Tipo de audio de un archivo completo, o null si no es audio. */
async function identifyAudio(blob) {
  let offset = 0;
  for (let tags = 0; tags < 4; tags++) {
    const head = new Uint8Array(await blob.slice(offset, offset + HEAD_BYTES).arrayBuffer());
    const kind = sniffAudio(head);
    if (kind !== 'id3') return kind ?? (offset ? 'mp3' : null);
    // La etiqueta ID3 es propia del MP3, pero también aparece en FLAC y AAC: decide lo que viene después.
    offset += head.subarray(6, 10).reduce((size, byte) => size * 128 + (byte & 0x7f), 0) + 10;
  }
  return 'mp3';
}

// ---- Descarga con reanudación ----

/** `temporary`: vale la pena reintentar más tarde. */
class DownloadError extends Error {
  constructor(message, { temporary = false } = {}) {
    super(message);
    this.temporary = temporary;
  }
}

const connectionLost = () =>
  new DownloadError('Se cortó la conexión. Se reintenta al recuperarla o al volver a abrir la aplicación.', { temporary: true });

function httpError(status) {
  if (status === 404 || status === 410) return new DownloadError('El archivo ya no está en el servidor.');
  if (status === 408 || status === 429 || status >= 500) {
    return new DownloadError('El servidor está ocupado. Probá de nuevo en un rato.', { temporary: true });
  }
  return new DownloadError('El servidor no permite descargar este archivo.');
}

const isHttps = (url) => {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
};

/** Señal que se aborta junto con `signal`, si no hay respuesta en `ms` o si después pasa STALL_MS sin touch(). */
function watchdog(signal, ms) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  let timer = setTimeout(abort, ms);
  if (signal.aborted) abort();
  signal.addEventListener('abort', abort);
  return {
    signal: controller.signal,
    touch() {
      clearTimeout(timer);
      timer = setTimeout(abort, STALL_MS);
    },
    stop() {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      abort();
    },
  };
}

/** Espera `ms`, o menos si se cancela o (con `untilOnline`) si vuelve la conexión. */
function pause(ms, signal, { untilOnline = false } = {}) {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      window.removeEventListener('online', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish);
    if (untilOnline) window.addEventListener('online', finish);
    if (signal.aborted) finish();
  });
}

/**
 * Archivo a medio bajar. Agrupa los fragmentos en Blobs, que el navegador puede tener en disco,
 * para que un FLAC grande no ocupe la memoria del teléfono.
 */
class PartialFile {
  constructor() {
    this.reset();
  }

  reset() {
    this.parts = [];
    this.pending = [];
    this.pendingBytes = 0;
    this.received = 0;
    this.total = 0; // tamaño que anunció el servidor, 0 si no lo dijo
    this.head = new Uint8Array(HEAD_BYTES);
  }

  add(chunk) {
    if (this.received < HEAD_BYTES) {
      this.head.set(chunk.subarray(0, HEAD_BYTES - this.received), this.received);
    }
    this.pending.push(chunk);
    this.pendingBytes += chunk.length;
    this.received += chunk.length;
    if (this.pendingBytes >= PART_BYTES) this.flush();
  }

  flush() {
    if (this.pending.length) this.parts.push(new Blob(this.pending));
    this.pending = [];
    this.pendingBytes = 0;
  }

  looksLikeAudio() {
    return sniffAudio(this.head.subarray(0, Math.min(this.received, HEAD_BYTES))) !== null;
  }

  toBlob() {
    this.flush();
    return new Blob(this.parts);
  }
}

/** Comprueba que una respuesta 206 siga justo donde quedó el archivo, y completa el total. */
function continuesFrom(response, length, file) {
  const range = /^bytes (\d+)-\d+\/(\d+|\*)$/.exec(response.headers.get('Content-Range') ?? '');
  const total = Number(range?.[2]) || (length ? file.received + length : 0);
  if (range && Number(range[1]) !== file.received) return false;
  if (file.total && total && file.total !== total) return false;
  file.total ||= total;
  return true;
}

/** Un intento de bajar lo que falta de `file`. */
async function fetchRest(format, file, signal, onProgress) {
  const notAudio = () => new DownloadError('El servidor no devolvió un archivo de audio.');
  const guard = watchdog(signal, RESPONSE_MS);
  try {
    const response = await fetch(format.url, {
      headers: file.received ? { Range: `bytes=${file.received}-` } : {},
      signal: guard.signal,
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    guard.touch();

    const length = Number(response.headers.get('Content-Length')) || 0;
    if (response.status === 206 && file.received) {
      if (!continuesFrom(response, length, file)) {
        file.reset();
        throw connectionLost();
      }
    } else if (response.status === 416) {
      file.reset();
      throw connectionLost();
    } else if (!response.ok) {
      throw httpError(response.status);
    } else {
      // Archivo entero: primer intento, o servidor que no sabe retomar.
      file.reset();
      file.total = length;
    }

    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      guard.touch();
      const hadHead = file.received >= HEAD_BYTES;
      file.add(value);
      if (!hadHead && file.received >= HEAD_BYTES && !file.looksLikeAudio()) throw notAudio();
      onProgress(file);
    }
    // No todos los navegadores avisan que el cuerpo llegó cortado.
    if (file.total && file.received < file.total) throw connectionLost();
    if (!file.looksLikeAudio()) throw notAudio();
  } finally {
    guard.stop();
  }
}

/** Baja un formato completo y verificado. -> { blob, format } */
async function fetchAudio(format, signal, onProgress) {
  const file = new PartialFile();
  let failures = 0;
  let best = 0; // lo máximo que se llegó a recibir: si no se supera, el intento no sirvió
  for (;;) {
    try {
      await fetchRest(format, file, signal, onProgress);
      break;
    } catch (error) {
      if (signal.aborted) throw error;
      if (error instanceof DownloadError && !error.temporary) throw error;
      if (navigator.onLine === false) {
        await pause(OFFLINE_CHECK_MS, signal, { untilOnline: true });
      } else {
        failures = file.received > best ? 1 : failures + 1;
        best = Math.max(best, file.received);
        const limit = file.received ? RETRY_DELAYS.length + 1 : MAX_FAILURES_AT_START;
        if (failures >= limit) throw error instanceof DownloadError ? error : connectionLost();
        await pause(RETRY_DELAYS[failures - 1], signal);
      }
      if (signal.aborted) throw error;
    }
  }
  if (format.size && file.received < format.size) {
    throw new DownloadError('El archivo está incompleto en el servidor.');
  }
  const blob = file.toBlob();
  const kind = await identifyAudio(blob);
  const { mime, label, lossless } = KINDS[kind];
  // Si el servidor mandó otro tipo de audio, se informa el real y no el prometido.
  const real = kind === kindFromName(format.mime) ? format : { ...format, mime, label, lossless, bitrate: 0 };
  return { blob: blob.slice(0, blob.size, mime), format: { ...real, size: blob.size } };
}

// El tipo puede venir con agregados: archive.org manda 'image/jpeg; charset=utf-8'.
const isImage = (blob) =>
  blob instanceof Blob && blob.size > 0 && blob.size <= MAX_ARTWORK_BYTES
  && /^image\/(jpeg|png|webp|gif|avif)(;|$)/i.test(blob.type);

/** archive.org solo permite leer sus carátulas desde JavaScript por /cors/. */
const readableArtwork = (url) =>
  url.replace(/^https:\/\/archive\.org\/services\/img\/([^/?#]+)$/, 'https://archive.org/cors/$1/__ia_thumb.jpg');

/** La carátula es opcional: si no se puede bajar devuelve null. */
async function fetchArtwork(url, signal) {
  if (!isHttps(url)) return null;
  const guard = watchdog(signal, STALL_MS);
  try {
    const response = await fetch(readableArtwork(url), {
      signal: guard.signal, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
    });
    const blob = await response.blob();
    return response.ok && isImage(blob) ? blob : null;
  } catch {
    return null;
  } finally {
    guard.stop();
  }
}

// ---- Archivos del equipo ----

/** Huella estable: tamaño más tres muestras. Leer entero un archivo grande llenaría la memoria. */
async function fingerprint(file) {
  const sample = 256 * 1024;
  const starts = file.size <= sample * 3
    ? [0, sample, sample * 2]
    : [0, Math.floor((file.size - sample) / 2), file.size - sample];
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (const start of starts) {
    const bytes = new Uint8Array(await file.slice(start, start + sample).arrayBuffer());
    for (const byte of bytes) {
      a = Math.imul(a ^ byte, 2654435761);
      b = Math.imul(b ^ byte, 1597334677);
    }
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  const hex = (number) => (number >>> 0).toString(16).padStart(8, '0');
  return `${hex(a)}${hex(b)}${file.size.toString(16)}`;
}

/** 'Artista - Título.ext' válido en Windows, Android y iPhone. */
function fileName({ artist, title }, ext) {
  let base = [artist, title].filter(Boolean).join(' - ')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .slice(0, 200);
  // Los sistemas limitan el nombre a 255 bytes, no a 255 letras.
  while (new TextEncoder().encode(base).length > 200) base = [...base].slice(0, -1).join('');
  base = base.replace(/^[. ]+|[. ]+$/g, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(base)) base = `_${base}`;
  return `${base || 'Tema'}.${ext}`;
}

const canPlay = (mime) => document.createElement('audio').canPlayType(mime) !== '';

// ---- Cola ----

/**
 * Cada entrada tiene { id, track, status, progress, error, temporary, queuedAt, controller } y,
 * cuando termina, { format, size, savedAt }.
 */
class Downloads extends EventTarget {
  #entries = new Map(); // en orden de llegada
  #active = new Set();
  #loading = null;
  #writes = Promise.resolve();
  #artworkUrls = new Map();
  #askedPersistence = false;

  /** Carga lo guardado y sigue con lo pendiente. No rechaza: sin almacenamiento igual se puede reproducir. */
  async init() {
    try {
      await this.#load();
    } catch (error) {
      console.error('No se pudieron cargar las descargas:', error);
      return;
    }
    window.addEventListener('online', this.#retryTemporary);
    this.#pump();
  }

  #load() {
    this.#loading ??= this.#readRecords().catch((error) => {
      this.#loading = null;
      throw error;
    });
    return this.#loading;
  }

  async #readRecords() {
    const records = await db.getAll('downloads');
    const early = this.#entries; // encolados antes de terminar de cargar
    this.#entries = new Map();
    for (const record of records.sort((a, b) => a.queuedAt - b.queuedAt)) {
      this.#entries.set(record.id, { ...record, progress: record.status === 'done' ? 1 : 0 });
    }
    for (const [id, entry] of early) {
      const saved = this.#entries.get(id);
      if (!saved || saved.status === 'error') {
        this.#entries.delete(id);
        this.#entries.set(id, entry);
      } else {
        this.#emit(saved);
      }
    }
  }

  #emit({ id, status, progress }) {
    this.dispatchEvent(new CustomEvent('change', { detail: { id, status, progress } }));
  }

  // Las escrituras van de a una y en orden, para que cancelar siempre gane sobre un guardado en curso.
  #write(task) {
    const result = this.#writes.then(() => this.#load()).then(task);
    this.#writes = result.catch(() => {});
    return result;
  }

  /** Lleva a la base el estado actual de un tema que no terminó de bajar. */
  #sync(id) {
    this.#write(async () => {
      const entry = this.#entries.get(id);
      if (!entry) {
        await this.#erase(id);
      } else if (entry.status !== 'done') {
        const { track, queuedAt, error, temporary } = entry;
        const failed = entry.status === 'error' && !temporary;
        await db.put('downloads', { id, track, queuedAt, status: failed ? 'error' : 'queued', error: failed ? error : null });
      }
    }).catch((error) => console.error('No se pudo guardar la cola de descargas:', error));
  }

  #erase(id) {
    return db.transaction(STORES, 'readwrite', (open) => {
      for (const store of STORES) open(store).delete(id);
    });
  }

  async #store(record, blob, artwork) {
    const { id } = record;
    await db.transaction(STORES, 'readwrite', (open) => {
      open('downloads').put(record);
      open('blobs').put(blob, id);
      if (artwork) open('artwork').put(artwork, id);
      else open('artwork').delete(id);
    });
    const saved = await db.get('blobs', id);
    if (saved?.size !== blob.size) {
      await this.#erase(id);
      throw new DownloadError('El navegador no guardó bien el archivo. Probá de nuevo.');
    }
    this.#forgetArtwork(id);
  }

  /** -> cantidad encolada; ignora lo no descargable y lo ya descargado o en cola. */
  enqueue(trackOrTracks) {
    let count = 0;
    for (const track of [trackOrTracks].flat()) {
      if (track?.downloadable !== true || track.source === 'youtube' || track.source === 'local') continue;
      const previous = this.#entries.get(track.id);
      if (previous && previous.status !== 'error') continue;
      this.#queue({ id: track.id, track });
      count++;
    }
    if (count) {
      this.#askPersistenceOnce();
      this.#load().then(() => this.#pump(), (error) => this.#failQueued(error));
    }
    return count;
  }

  #queue({ id, track }) {
    const last = [...this.#entries.values()].at(-1)?.queuedAt ?? 0;
    const entry = { id, track, status: 'queued', progress: 0, error: null, queuedAt: Math.max(Date.now(), last + 1) };
    this.#entries.delete(id); // al reintentar pasa al final
    this.#entries.set(id, entry);
    this.#sync(id);
    this.#emit(entry);
  }

  #failQueued(error) {
    for (const entry of this.#entries.values()) {
      if (entry.status === 'queued') this.#fail(entry, error);
    }
  }

  #retryTemporary = () => {
    const failed = [...this.#entries.values()].filter(({ status, temporary }) => status === 'error' && temporary);
    for (const entry of failed) this.#queue(entry);
    this.#pump();
  };

  #pump() {
    for (const entry of this.#entries.values()) {
      if (this.#active.size >= MAX_PARALLEL) return;
      if (entry.status === 'queued' && !this.#active.has(entry.id)) this.#process(entry);
    }
  }

  async #process(entry) {
    this.#active.add(entry.id);
    entry.controller = new AbortController();
    entry.status = 'downloading';
    this.#emit(entry);
    const { signal } = entry.controller;
    try {
      const artwork = fetchArtwork(entry.track.artwork, signal);
      const { blob, format } = await this.#fetchBest(entry, signal);
      const record = {
        id: entry.id, track: entry.track, queuedAt: entry.queuedAt,
        status: 'done', format, size: blob.size, savedAt: Date.now(),
      };
      const cover = await artwork;
      await this.#write(async () => {
        if (signal.aborted) return;
        await this.#store(record, blob, cover);
      });
      if (!signal.aborted) {
        Object.assign(entry, record, { progress: 1, error: null });
        this.#emit(entry);
      }
    } catch (error) {
      if (!signal.aborted) this.#fail(entry, error);
      // Bajar el resto de la cola gastaría datos para nada.
      if (error?.name === 'QuotaExceededError') this.#failQueued(error);
    } finally {
      entry.controller = null;
      this.#active.delete(entry.id);
      this.#pump();
    }
  }

  #fail(entry, error) {
    const known = error instanceof DownloadError || error?.cause instanceof DOMException;
    if (!known) console.error('Error inesperado al descargar:', error);
    entry.status = 'error';
    entry.progress = 0;
    entry.error = known ? error.message : 'No se pudo descargar. Probá de nuevo.';
    entry.temporary = error?.temporary === true;
    this.#sync(entry.id);
    this.#emit(entry);
  }

  /** Prueba los formatos de mejor a peor hasta que uno baje completo. */
  async #fetchBest(entry, signal) {
    const { track } = entry;
    const formats = rankFormats(track, getSetting('downloadQuality')).filter(({ url }) => isHttps(url));
    let failure = null;
    for (const format of formats) {
      const estimated = format.size || format.bitrate * 125 * track.duration;
      let lastEvent = 0;
      const onProgress = (file) => {
        const total = file.total || estimated;
        entry.progress = total ? Math.min(file.received / total, 0.99) : 0;
        if (Date.now() - lastEvent < EVENT_INTERVAL_MS) return;
        lastEvent = Date.now();
        this.#emit(entry);
      };
      try {
        return await fetchAudio(format, signal, onProgress);
      } catch (error) {
        if (signal.aborted || !(error instanceof DownloadError)) throw error;
        failure = failure?.temporary ? failure : error;
      }
    }
    throw failure ?? new DownloadError('Este tema no tiene un formato que este equipo pueda reproducir.');
  }

  /** Saca un tema de la cola o corta su descarga. No toca lo ya descargado. */
  cancel(id) {
    const entry = this.#entries.get(id);
    if (!entry || entry.status === 'done') return;
    this.#entries.delete(id);
    entry.controller?.abort();
    this.#sync(id);
    this.#emit({ id, status: 'none', progress: 0 });
  }

  async remove(id) {
    await this.#load();
    if (this.#entries.get(id)?.status !== 'done') {
      this.cancel(id);
      return;
    }
    await this.#write(() => this.#erase(id));
    this.#entries.delete(id);
    this.#forgetArtwork(id);
    this.#emit({ id, status: 'none', progress: 0 });
  }

  getStatus(id) {
    const { status = 'none', progress = 0, error = null } = this.#entries.get(id) ?? {};
    return { status, progress, error };
  }

  /** Lo descargado, de lo más nuevo a lo más viejo. */
  async getAll() {
    await this.#load();
    return [...this.#entries.values()]
      .filter(({ status }) => status === 'done')
      .sort((a, b) => b.savedAt - a.savedAt)
      .map(({ id, track, size, format, savedAt }) => ({ id, track, size, format, savedAt }));
  }

  /** Lo que está en cola, bajando o falló, en orden. -> [{ id, track, status, progress, error }] */
  getPending() {
    return [...this.#entries.values()]
      .filter(({ status }) => status !== 'done')
      .map(({ id, track, status, progress, error }) => ({ id, track, status, progress, error }));
  }

  async getBlob(id) {
    try {
      await this.#load();
      if (this.#entries.get(id)?.status !== 'done') return null;
      return (await db.get('blobs', id)) ?? null;
    } catch (error) {
      console.error('No se pudo leer la descarga:', error);
      return null;
    }
  }

  getArtworkUrl(id) {
    if (!this.#artworkUrls.has(id)) {
      const url = db.get('artwork', id).then(
        (blob) => (blob ? URL.createObjectURL(blob) : null),
        () => null,
      );
      this.#artworkUrls.set(id, url);
      // Solo se recuerda lo que existe: la carátula puede llegar más tarde.
      url.then((value) => {
        if (!value && this.#artworkUrls.get(id) === url) this.#artworkUrls.delete(id);
      });
    }
    return this.#artworkUrls.get(id);
  }

  #forgetArtwork(id) {
    this.#artworkUrls.get(id)?.then((url) => url && URL.revokeObjectURL(url));
    this.#artworkUrls.delete(id);
  }

  /** Exporta el archivo al equipo. En iPhone abre el menú para compartir, que permite guardarlo en Archivos. */
  async saveToDevice(id) {
    const blob = await this.getBlob(id);
    if (!blob) throw new Error('Ese tema no está descargado.');
    const { ext } = KINDS[kindFromName(blob.type)] ?? KINDS.mp3;
    const file = new File([blob], fileName(this.#entries.get(id).track, ext), { type: blob.type });
    if (isIOS && navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return;
      } catch (error) {
        if (error.name === 'AbortError') return; // se cerró el menú sin elegir nada
      }
    }
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 5 * 60_000);
  }

  /**
   * Copia archivos del equipo a la aplicación. Los que no se pueden usar se saltean y se informan
   * en onProgress({ done, total, name, error }). Solo rechaza si no queda espacio.
   */
  async importFiles(files, { onProgress } = {}) {
    await this.#load();
    this.#askPersistenceOnce();
    const list = files instanceof Blob ? [files] : Array.from(files);
    const tracks = new Map();
    for (const [index, file] of list.entries()) {
      let error = null;
      try {
        const track = await this.#importFile(file);
        tracks.set(track.id, track);
      } catch (failure) {
        if (failure.name === 'QuotaExceededError') throw failure;
        if (!(failure instanceof DownloadError)) console.error('No se pudo importar:', failure);
        error = failure instanceof DownloadError ? failure.message : 'No se pudo leer el archivo.';
      }
      onProgress?.({ done: index + 1, total: list.length, name: file.name, error });
    }
    return [...tracks.values()];
  }

  async #importFile(file) {
    const kind = await identifyAudio(file);
    if (!kind) throw new DownloadError('No es un archivo de audio conocido.');
    const { mime, label, lossless } = KINDS[kind];
    if (!canPlay(mime)) throw new DownloadError(`Este navegador no puede reproducir archivos ${label}.`);

    const sourceId = await fingerprint(file);
    const id = `local:${sourceId}`;
    const existing = this.#entries.get(id);
    if (existing) return existing.track;

    const tags = await readTags(file).catch(() => null);
    const track = {
      id,
      source: 'local',
      sourceId,
      title: tags?.title || file.name.replace(/\.[^.]+$/, ''),
      artist: tags?.artist || '',
      album: tags?.album || '',
      duration: tags?.duration || 0,
      artwork: '',
      downloadable: false,
      license: '',
      permalink: '',
      formats: [],
    };
    const format = { url: '', mime, label, lossless, bitrate: 0, ...tags?.format, size: file.size };
    const now = Date.now();
    const record = { id, track, queuedAt: now, status: 'done', format, size: file.size, savedAt: now };
    await this.#write(() => this.#store(record, file.slice(0, file.size, mime), isImage(tags?.artwork) ? tags.artwork : null));
    const entry = { ...record, progress: 1, error: null };
    this.#entries.set(id, entry);
    this.#emit(entry);
    return track;
  }

  /**
   * `used` es lo que ocupa la música guardada y `quota` el tope que informa el navegador.
   * Chrome informa siempre unos 10 GB más de lo usado, así que no sirve como espacio libre real.
   */
  async getUsage() {
    const used = (await this.getAll()).reduce((sum, { size }) => sum + size, 0);
    try {
      const [{ quota = 0 }, persisted] = await Promise.all([navigator.storage.estimate(), navigator.storage.persisted()]);
      return { used, quota, persisted };
    } catch {
      return { used, quota: 0, persisted: false }; // navigator.storage solo existe con https
    }
  }

  /** Pide que el navegador no borre los datos si le falta espacio. */
  async requestPersistence() {
    try {
      return (await navigator.storage.persisted()) || (await navigator.storage.persist());
    } catch {
      return false;
    }
  }

  #askPersistenceOnce() {
    if (this.#askedPersistence) return;
    this.#askedPersistence = true;
    this.requestPersistence();
  }
}

export const downloads = new Downloads();
