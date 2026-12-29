// Service worker: guarda la aplicación completa para que abra al instante y sin conexión.
// Solo responde por los archivos de la lista. El audio y las fuentes de música nunca pasan por acá.

// <generado> por herramientas/generar_sw.py, no editar a mano
const VERSION = '85df1550bab163ae';
const ARCHIVOS = [
  ['css/app.css', 'ee97de85779926cc'],
  ['icons/apple-touch-icon.png', 'f3c68144996c2afd'],
  ['icons/atajo-biblioteca.png', '85475414cb00a9e1'],
  ['icons/atajo-buscar.png', '6b0c6a6674a7089e'],
  ['icons/favicon.ico', '9b47b9fa04640797'],
  ['icons/icon-192.png', 'beb959041153d438'],
  ['icons/icon-512.png', '748602ec1ae704be'],
  ['icons/icon-maskable-192.png', '35f86d33635a0e31'],
  ['icons/icon-maskable-512.png', 'de93693c51a1c650'],
  ['icons/icon.svg', 'af7558f78d6c9158'],
  ['index.html', 'c5c6041e0f360e79'],
  ['js/app.js', '83c4ae2561266e18'],
  ['js/core/db.js', '491f51a19bf211b5'],
  ['js/core/downloads.js', '99669e52de31476a'],
  ['js/core/equalizer.js', '73ce816aa5d444ca'],
  ['js/core/library.js', 'ca570258c577e951'],
  ['js/core/platform.js', '36ae1bb8552d9ca4'],
  ['js/core/player.js', 'd968e82927e50c3d'],
  ['js/core/pwa.js', '12f7c115dc0fec2f'],
  ['js/core/settings.js', 'd3c68af49ddeb3c4'],
  ['js/core/youtube-player.js', 'c78bec4ddf8b34da'],
  ['js/sources/archive.js', '909130db261584df'],
  ['js/sources/audius.js', '62ab8d449e91336f'],
  ['js/sources/index.js', 'daf1adf06914bfb6'],
  ['js/sources/jamendo.js', 'bf90d3479f12b1a0'],
  ['js/sources/local.js', '08a57215befae2f0'],
  ['js/sources/youtube.js', 'b2f9815f956987fc'],
  ['js/ui/collection.js', '00536efec9ef5f01'],
  ['js/ui/dom.js', '2789b449ad1499c5'],
  ['js/ui/guard.js', '19114b188a1039fb'],
  ['js/ui/home.js', 'b2ac41cbabb9a915'],
  ['js/ui/library.js', '4f0d1d77e4f07a21'],
  ['js/ui/panels.js', '328c0d2bfb28d2d0'],
  ['js/ui/player-view.js', 'ebfe4e48e4b04636'],
  ['js/ui/router.js', 'e39588224adf837d'],
  ['js/ui/search.js', '142ae35dfbd7478c'],
  ['js/ui/services.js', 'd8c8b624105137f5'],
  ['js/ui/settings.js', 'ab9b7445196891f4'],
  ['js/ui/tracks.js', '1af70f9c9a43e29c'],
  ['manifest.webmanifest', 'c827aae1ae9d2468'],
];
// </generado>

const BASE = new URL('./', self.location).href;
const INICIO = `${BASE}index.html`;
const PROPIOS = new Set(ARCHIVOS.map(([ruta]) => new URL(ruta, BASE).href));
const DE_TEXTO = /\.(css|html|js|json|svg|txt|webmanifest)$/;

// En GitHub Pages todos los repositorios de una cuenta comparten origen y, por lo tanto, cachés.
// La carpeta en el nombre evita borrar las de otro proyecto.
const PREFIJO = `spotyfree ${new URL(BASE).pathname} `;
const CACHE = PREFIJO + VERSION;

self.addEventListener('install', (event) => {
  event.waitUntil(guardarTodo());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(borrarVersionesViejas().then(() => self.clients.claim()));
});

// La versión nueva espera a que la página lo pida: activarla sola podría cortar la música.
self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const { origin, pathname } = new URL(request.url);
  let clave = origin + pathname;
  if (request.mode === 'navigate' && clave === BASE) clave = INICIO;
  if (!PROPIOS.has(clave)) return;
  event.respondWith(responder(clave, request));
});

async function responder(clave, request) {
  try {
    const cache = await caches.open(CACHE);
    const guardado = await cache.match(clave);
    if (guardado) return guardado;
  } catch {
    // Almacenamiento dañado o borrado por el sistema: queda la red.
  }
  return fetch(request);
}

// Se instala la versión completa o no se instala. Después de publicar, la red de GitHub Pages puede
// entregar por unos minutos archivos viejos junto con el sw.js nuevo: la huella evita guardar esa mezcla.
async function guardarTodo() {
  const cache = await caches.open(CACHE);
  await Promise.all(ARCHIVOS.map(async ([ruta, huella]) => {
    const url = new URL(ruta, BASE).href;
    const respuesta = await fetch(url, { cache: 'reload' });
    if (!respuesta.ok) throw new Error(`${ruta}: el servidor respondió ${respuesta.status}`);
    const datos = await respuesta.arrayBuffer();
    if (await calcularHuella(ruta, datos) !== huella) {
      throw new Error(`${ruta} no coincide con sw.js. Se reintenta en la próxima búsqueda de versión.`);
    }
    const tipo = respuesta.headers.get('Content-Type') ?? '';
    await cache.put(url, new Response(datos, { headers: { 'Content-Type': tipo } }));
  }));
}

// Mismo cálculo que en generar_sw.py.
async function calcularHuella(ruta, datos) {
  let bytes = new Uint8Array(datos);
  if (DE_TEXTO.test(ruta)) bytes = bytes.filter((b, i) => b !== 13 || bytes[i + 1] !== 10);
  const resumen = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(resumen.subarray(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function borrarVersionesViejas() {
  const nombres = await caches.keys();
  const viejas = nombres.filter((nombre) => nombre.startsWith(PREFIJO) && nombre !== CACHE);
  await Promise.all(viejas.map((nombre) => caches.delete(nombre)));
}
