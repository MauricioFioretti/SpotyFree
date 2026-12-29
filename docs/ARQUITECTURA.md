# Arquitectura de SpotyFree

Documento técnico para quien vaya a tocar el código. Define qué hace cada módulo y qué expone. Si cambiás una firma, actualizala acá.

## Decisiones de base

| Decisión | Motivo |
|---|---|
| Aplicación web instalable (PWA), módulos ES, sin dependencias ni compilación | Funciona en Android y iPhone desde una URL, se instala en la pantalla de inicio y se aloja gratis en GitHub Pages. En otra PC alcanza con tener Python. |
| Audio con el elemento `<audio>` nativo, sin Web Audio por defecto | El navegador decodifica el archivo tal como llega, sin procesarlo. En iPhone, Web Audio se queda mudo al bloquear la pantalla ([WebKit 291892](https://bugs.webkit.org/show_bug.cgi?id=291892)), así que ahí no se usa nunca. |
| El audio no pasa por el service worker | Los pedidos parciales (`Range`) a través de un service worker son una fuente conocida de fallos en Safari. Lo descargado se reproduce desde un `blob:` guardado en IndexedDB. |
| Todas las rutas son relativas (`./js/app.js`) | En GitHub Pages la aplicación vive en `/<repositorio>/`, no en la raíz del dominio. |
| Todo texto que viene de una fuente externa se trata como no confiable | Títulos y artistas los escriben terceros. Se insertan con `textContent`, nunca con `innerHTML`. |

## Fuentes de música

Probadas desde un navegador el 2026-12-29.

| Fuente | Calidad | Descarga | Notas |
|---|---|---|---|
| Internet Archive | FLAC sin pérdida, MP3 | Sí | Se busca solo en sellos libres (`netlabels`) y recitales autorizados (`etree`). Un enlace pegado admite además ítems con licencia libre declarada. Permite CORS y `Range`. Puede tardar varios segundos en responder. |
| Audius | MP3 de 320 kbps | Solo si el artista la habilitó (`is_downloadable`) | Sin clave. `/stream` redirige dos veces y termina en un servidor con CORS y `Range`. |
| Jamendo | MP3, FLAC | Según el tema | Necesita un `client_id` gratuito que carga cada usuario. |
| YouTube | La del reproductor de YouTube | No | Solo con el reproductor oficial incrustado y visible. Sus reglas prohíben descargar, separar el audio y reproducir en segundo plano. Puede mostrar anuncios. |
| Archivos propios | La del archivo | Ya están en el equipo | Se copian a IndexedDB. |

Descartadas: Spotify (audio cifrado, exige Premium), Openverse (10 búsquedas por día sin clave) y ccMixter (no envía cabeceras CORS).

## Tipos

Son objetos planos que se pueden guardar en IndexedDB.

```js
/**
 * @typedef {Object} Track
 * @property {string} id           `${source}:${sourceId}`. En archive: `archive:<identificador>/<archivo sin extensión>`
 * @property {'audius'|'archive'|'jamendo'|'youtube'|'local'} source
 * @property {string} sourceId
 * @property {string} title
 * @property {string} artist
 * @property {string} album        '' si no se sabe
 * @property {number} duration     segundos, 0 si no se sabe
 * @property {string} artwork      URL https de unos 480 px, o ''
 * @property {boolean} downloadable
 * @property {string} license      '' si no se sabe
 * @property {string} permalink    página pública del tema, o ''
 * @property {Format[]} formats    de mejor a peor; [] en youtube y local
 */
/**
 * @typedef {Object} Format
 * @property {string} url
 * @property {string} mime         'audio/flac', 'audio/mpeg', ...
 * @property {string} label        texto corto para la interfaz: 'FLAC', 'FLAC 24-bit', 'MP3 320'
 * @property {boolean} lossless
 * @property {number} bitrate      kbps, 0 si no se sabe
 * @property {number} size         bytes, 0 si no se sabe
 */
/**
 * @typedef {Object} Album
 * @property {string} id           `${source}:album:${sourceId}`
 * @property {string} source
 * @property {string} title
 * @property {string} artist
 * @property {string} artwork
 * @property {string} year
 * @property {string} license
 * @property {string} permalink
 */
/**
 * @typedef {Object} Playlist
 * @property {string} id
 * @property {string} name
 * @property {Track[]} tracks
 * @property {number} createdAt
 * @property {number} updatedAt
 */
```

## Módulos

### `js/sources/index.js`

```js
export const SOURCES;  // [{ id, name, description, downloadable, needsKey }]
export const GENRES;   // [{ id, name }]

// Llama a onResult apenas responde cada fuente. Nunca rechaza por una fuente caída: informa error en su resultado.
export async function search(query, { limit = 20, signal, onResult } = {});
//   -> [{ source, tracks: Track[], albums: Album[], error: string | null }]

// Secciones de la pantalla de inicio, entregadas de a una.
export async function home({ signal, onSection } = {});
//   -> [{ id, title, subtitle, kind: 'tracks' | 'albums', items }]

export async function browseGenre(genreId, { limit = 30, signal } = {}); // -> { tracks, albums }
export async function getAlbum(albumId, { signal } = {});                // -> { album, tracks }

// Enlaces de YouTube, Audius y archive.org. Rechaza con un Error cuyo message se puede mostrar.
export async function importFromUrl(url, { signal } = {});               // -> { title, tracks }

// Mejor formato que este navegador puede reproducir. quality: 'max' | 'high' | 'saver'
export function rankFormats(track, quality);                             // -> Format[]
```

### `js/sources/local.js`

```js
export async function readTags(file); // -> { title, artist, album, duration, artwork: Blob | null, format: Format }
```

### `js/core/settings.js`

Guarda en `localStorage`. Lectura y escritura sincrónicas.

```js
export const DEFAULTS;
export function getSetting(key);
export function setSetting(key, value);    // -> false si el valor no es válido
export function onSettingChange(callback); // callback(key, value); devuelve la función para desuscribirse
```

| Clave | Valor inicial | Valores |
|---|---|---|
| `streamQuality`, `downloadQuality` | `'max'` | `'max'`, `'high'`, `'saver'` |
| `crossfade` | `0` | segundos, 0 a 12 |
| `eqEnabled` | `false` | booleano |
| `eqGains` | diez ceros | dB, de -12 a 12 |
| `eqPreset` | `'flat'` | texto |
| `volume` | `1` | 0 a 1 |
| `shuffle` | `false` | booleano |
| `repeat` | `'off'` | `'off'`, `'all'`, `'one'` |
| `jamendoClientId`, `youtubeApiKey` | `''` | texto |
| `sources` | todas en `true` | `{ audius, archive, jamendo, youtube }` |

### `js/core/db.js`

Envoltorio de IndexedDB con promesas (`get`, `getAll`, `put`, `del`, `clear`). Almacenes: `playlists`, `likes`, `history`, `downloads`, `blobs`, `artwork`.

### `js/core/library.js`

```js
export const library; // EventTarget. Evento 'change', detail: { what: 'playlists' | 'likes' | 'history' }

await library.init();
await library.getPlaylists();            await library.getPlaylist(id);
await library.createPlaylist(name, tracks = []);
await library.renamePlaylist(id, name);  await library.deletePlaylist(id);
await library.addToPlaylist(id, tracks); // -> { added, skipped }
await library.removeFromPlaylist(id, trackId);
await library.moveInPlaylist(id, fromIndex, toIndex);
await library.toggleLike(track);         // -> boolean
library.isLiked(trackId);                // sincrónico
await library.getLikes();                // -> Track[]
await library.addHistory(track);         await library.getHistory(limit = 30);
await library.exportLibrary();           // -> Blob JSON
await library.importLibrary(file);       // -> { playlists, likes }, cantidades
```

### `js/core/downloads.js`

```js
export const downloads; // EventTarget. Evento 'change', detail: { id, status, progress }

await downloads.init();
downloads.enqueue(trackOrTracks);        // -> cantidad encolada; ignora lo no descargable y lo ya descargado
downloads.cancel(id);                    await downloads.remove(id);
downloads.getStatus(id);                 // sincrónico -> { status: 'none'|'queued'|'downloading'|'done'|'error', progress: 0..1, error }
await downloads.getAll();                // -> [{ id, track, size, format, savedAt }]
downloads.getPending();                  // -> [{ id, track, status, progress, error }], lo que está en cola o falló
await downloads.getBlob(id);             // -> Blob | null
await downloads.getArtworkUrl(id);       // -> blob: | null (memorizada, no hay que revocarla)
await downloads.saveToDevice(id);        // exporta el archivo al equipo
await downloads.importFiles(files, { onProgress }); // -> Track[] con source 'local'; onProgress({ done, total, name, error })
await downloads.getUsage();              // -> { used, quota, persisted }
await downloads.requestPersistence();    // -> boolean
```

### `js/core/platform.js`

```js
export const isIOS;
export const isStandalone;      // abierta desde la pantalla de inicio
export const canUseWebAudio;    // false en iOS
```

### `js/core/player.js`

```js
export const player; // EventTarget

player.init({ youtubeContainer });       // elemento donde se incrusta el reproductor de YouTube
// Estado de solo lectura
player.current; player.queue; player.index; player.playing; player.loading;
player.position; player.duration; player.volume; player.shuffle; player.repeat;
player.engine;                           // 'audio' | 'youtube'
player.quality;                          // { label, lossless, bitrate, offline } | null
player.sleepTimer;                       // marca de tiempo de fin, o 0
// Acciones
player.playTracks(tracks, startIndex = 0); // llamar dentro de un toque del usuario
player.playNext(tracks); player.addToQueue(tracks);
player.toggle(); player.play(); player.pause(); player.next(); player.prev();
player.jumpTo(index); player.seek(seconds); player.setVolume(value);
player.toggleShuffle(); player.cycleRepeat();
player.removeFromQueue(index); player.moveInQueue(from, to); player.clearQueue();
player.setSleepTimer(minutes);           // 0 lo cancela
```

Eventos: `trackchange`, `state`, `time` (unas 4 veces por segundo), `queue`, `quality`, `error` (`detail: { track, message }`).

Para cada tema prueba en orden: copia descargada, reproductor de YouTube si corresponde y los formatos de `rankFormats`. Si uno falla, sigue con el próximo.

### `js/core/equalizer.js`

Exporta `EQ_BANDS` (diez frecuencias en Hz) y `EQ_PRESETS` (`[{ id, name, gains }]`).

### `js/core/youtube-player.js`

Envoltorio de la API oficial de incrustación de YouTube, cargada solo cuando hace falta. Lo usa `player.js`.

### `js/core/pwa.js`

```js
export function registerServiceWorker({ onUpdate } = {}); // onUpdate(aplicar) cuando hay versión nueva
export function canInstall();                              // hay aviso de instalación disponible (Android, escritorio)
export async function promptInstall();                     // -> boolean
export function onInstallChange(callback);               // callback(canInstall()); devuelve la función para desuscribirse
```

### Interfaz

`index.html`, `css/app.css`, `js/app.js` (arranque y navegación) y `js/ui/*.js` (pantallas y componentes).

### Plataforma

`sw.js`, `manifest.webmanifest`, `icons/`, `servidor.py`, `iniciar.bat` e `iniciar.sh`.

`herramientas/generar_sw.py` escribe en `sw.js` la lista de archivos con sus huellas. Hay que correrlo después de cualquier cambio y antes de publicar: si una huella no coincide, el service worker no se instala.

## Pruebas

`pruebas/integracion.py` recorre la aplicación con un navegador real y las fuentes reales. Las instrucciones están al principio del archivo.
