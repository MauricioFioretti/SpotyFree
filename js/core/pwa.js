// Instalación de la aplicación y avisos de versión nueva.

const ENTRE_BUSQUEDAS = 60_000; // ms mínimos entre dos búsquedas de versión nueva
const ESPERA_MAXIMA = 5_000;    // ms que se espera a que la versión nueva tome el control

let avisoInstalacion = null; // evento beforeinstallprompt, sirve una sola vez
const oyentesInstalacion = new Set();

function cambioInstalacion() {
  for (const callback of oyentesInstalacion) callback(canInstall());
}

// Se escucha desde que carga el módulo: el navegador puede avisar antes de que la interfaz esté lista.
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  avisoInstalacion = event;
  cambioInstalacion();
});

window.addEventListener('appinstalled', () => {
  avisoInstalacion = null;
  cambioInstalacion();
});

/** Indica si se puede mostrar el aviso de instalación. En iPhone siempre es false: se instala desde Compartir. */
export function canInstall() {
  return avisoInstalacion !== null;
}

/** Muestra el aviso de instalación. Llamar dentro de un toque del usuario. Devuelve si aceptó. */
export async function promptInstall() {
  const aviso = avisoInstalacion;
  if (!aviso) return false;
  avisoInstalacion = null;
  try {
    aviso.prompt();
    cambioInstalacion();
    const { outcome } = await aviso.userChoice;
    return outcome === 'accepted';
  } catch {
    return false;
  }
}

/** Llama a callback(canInstall()) cuando cambia. Devuelve la función para desuscribirse. */
export function onInstallChange(callback) {
  oyentesInstalacion.add(callback);
  return () => oyentesInstalacion.delete(callback);
}

/**
 * Registra el service worker. Cuando hay una versión nueva lista llama a onUpdate(aplicar);
 * aplicar() la activa y recarga la página. Mientras no se llame, la página sigue con la versión que tenía.
 */
export function registerServiceWorker({ onUpdate } = {}) {
  if (!window.isSecureContext || !('serviceWorker' in navigator)) return;
  conectar(onUpdate).catch((error) => {
    console.warn('No se pudo preparar el uso sin conexión:', error);
  });
}

async function conectar(onUpdate) {
  const contenedor = navigator.serviceWorker;
  let vigente = contenedor.controller; // versión con la que cargó esta página; null en la primera visita
  let registro = null;
  let avisado = null;
  let aceptada = false;
  let recargando = false;

  const recargar = () => {
    if (recargando) return;
    recargando = true;
    location.reload();
  };

  const aplicar = () => {
    aceptada = true;
    if (!registro?.waiting) {
      recargar();
      return;
    }
    registro.waiting.postMessage({ type: 'SKIP_WAITING' });
    setTimeout(recargar, ESPERA_MAXIMA);
  };

  const avisar = (worker) => {
    if (avisado === worker) return;
    avisado = worker;
    onUpdate?.(aplicar);
  };

  contenedor.addEventListener('controllerchange', () => {
    if (aceptada) recargar();
    // Otra pestaña aplicó la versión nueva: acá se ofrece, sin cortar lo que esté sonando.
    else if (vigente && vigente !== contenedor.controller) avisar(contenedor.controller);
    vigente ??= contenedor.controller;
  });

  const registrar = async () => {
    const nuevo = await contenedor.register(new URL('../../sw.js', import.meta.url), { updateViaCache: 'none' });
    registro = nuevo;
    // No alcanza con mirar controller: es null si la página cargó con una recarga forzada.
    vigente ??= nuevo.active;
    const revisar = (worker) => {
      if (worker?.state === 'installed' && nuevo.active && nuevo.active !== worker) avisar(worker);
    };
    const seguir = (worker) => worker?.addEventListener('statechange', () => revisar(worker));
    revisar(nuevo.waiting);
    seguir(nuevo.installing);
    nuevo.addEventListener('updatefound', () => seguir(nuevo.installing));
  };

  // Una aplicación instalada puede pasar días abierta sin recargar: se busca al volver a ella.
  let ultima = Date.now();
  const buscar = () => {
    if (document.visibilityState !== 'visible' || Date.now() - ultima < ENTRE_BUSQUEDAS) return;
    ultima = Date.now();
    // Si la primera instalación falló no queda nada que actualizar y hay que registrar otra vez.
    const existe = registro && (registro.installing || registro.waiting || registro.active);
    (existe ? registro.update() : registrar()).catch(() => {}); // sin conexión se prueba la próxima vez
  };
  document.addEventListener('visibilitychange', buscar);
  window.addEventListener('online', buscar);

  await registrar();
}
