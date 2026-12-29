// Punto único de entrada a las fuentes: las consulta en paralelo, traduce los errores
// y revisa todo lo que devuelven antes de entregarlo a la interfaz.

import { getSetting } from '../core/settings.js';
import * as audius from './audius.js';
import * as archive from './archive.js';
import * as jamendo from './jamendo.js';
import * as youtube from './youtube.js';

const SOURCE_LIMIT_MS = 15000;
// Abrir un disco es un pedido puntual y archive.org a veces tarda más que en una búsqueda.
const OPEN_LIMIT_MS = 20000;
const CACHE_MS = 5 * 60 * 1000;
const CACHE_ENTRIES = 120;

export const SOURCES = [
  {
    id: 'archive',
    name: 'Internet Archive',
    description: 'Discos de sellos libres y recitales en vivo. Muchos están en FLAC, sin pérdida.',
    downloadable: true,
    needsKey: false,
  },
  {
    id: 'audius',
    name: 'Audius',
    description: 'Artistas independientes en MP3 de 320 kbps. Se descarga solo lo que cada artista permite.',
    downloadable: true,
    needsKey: false,
  },
  {
    id: 'jamendo',
    name: 'Jamendo',
    description: 'Música independiente con licencias libres. Necesita un client_id gratuito.',
    downloadable: true,
    needsKey: true,
  },
  {
    id: 'youtube',
    name: 'YouTube',
    description: 'Suena en el reproductor oficial y no se puede descargar. Para buscar necesita una clave gratuita; para agregar enlaces de videos, no.',
    downloadable: false,
    needsKey: true,
  },
];

// Cada género, dicho como lo entiende cada fuente. En Audius, `query` busca por texto
// los que ahí casi no tienen temas propios.
const GENRE_MAP = [
  { id: 'cumbia', name: 'Cumbia', audius: { query: 'cumbia' }, archive: 'cumbia', jamendo: 'cumbia' },
  { id: 'tango', name: 'Tango', audius: { query: 'tango' }, archive: 'tango', jamendo: 'tango' },
  { id: 'reggaeton', name: 'Reggaetón', audius: { genre: 'Reggaeton' }, archive: 'reggaeton OR dembow', jamendo: 'reggaeton' },
  { id: 'latino', name: 'Latino', audius: { genre: 'Latin' }, archive: 'latin OR latino OR salsa OR bossa', jamendo: 'latin' },
  { id: 'folclore', name: 'Folk y folclore', audius: { genre: 'Folk' }, archive: 'folklore OR folclore OR andina OR "world music"', jamendo: 'folk' },
  { id: 'rock', name: 'Rock', audius: { genre: 'Rock' }, archive: 'rock', jamendo: 'rock' },
  { id: 'pop', name: 'Pop', audius: { genre: 'Pop' }, archive: 'pop', jamendo: 'pop' },
  { id: 'electronica', name: 'Electrónica', audius: { genre: 'Electronic' }, archive: 'electronic OR electronica', jamendo: 'electronic' },
  { id: 'house', name: 'House y techno', audius: { genre: 'House' }, archive: 'house OR techno', jamendo: 'house+techno' },
  { id: 'hiphop', name: 'Hip hop', audius: { genre: 'Hip-Hop/Rap' }, archive: '"hip hop" OR "hip-hop" OR hiphop OR rap', jamendo: 'hiphop+rap' },
  { id: 'lofi', name: 'Lo-fi', audius: { genre: 'Lo-Fi' }, archive: 'lofi OR "lo-fi" OR downtempo', jamendo: 'lofi+chillout' },
  { id: 'jazz', name: 'Jazz', audius: { genre: 'Jazz' }, archive: 'jazz', jamendo: 'jazz' },
  { id: 'soul', name: 'Soul y R&B', audius: { genre: 'R&B/Soul' }, archive: 'soul OR funk OR rnb', jamendo: 'soul+rnb' },
  { id: 'clasica', name: 'Clásica', audius: { genre: 'Classical' }, archive: 'classical OR piano OR orchestra', jamendo: 'classical' },
  { id: 'metal', name: 'Metal', audius: { genre: 'Metal' }, archive: 'metal', jamendo: 'metal' },
  { id: 'reggae', name: 'Reggae', audius: { genre: 'Reggae' }, archive: 'reggae OR dub', jamendo: 'reggae' },
];

export const GENRES = GENRE_MAP.map(({ id, name }) => ({ id, name }));

const nameOf = (sourceId) => SOURCES.find((source) => source.id === sourceId)?.name ?? sourceId;

// ---------- Pedidos ----------

/** Error cuyo message ya está escrito para mostrarse en pantalla. */
class SourceError extends Error {}

class HttpError extends Error {
  constructor(status, body) {
    super(`HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

const cache = new Map(); // url -> { time, json }

function remember(url, json) {
  cache.delete(url);
  cache.set(url, { time: Date.now(), json });
  if (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value);
}

const abortError = () => new DOMException('Se canceló el pedido.', 'AbortError');

const pause = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => { clearTimeout(timer); reject(abortError()); }, { once: true });
});

async function request(url, signal, init) {
  const response = await fetch(url, { signal, credentials: 'omit', ...init });
  const json = await response.json().catch((error) => {
    if (error.name === 'AbortError') throw error;
    return null;
  });
  return { ok: response.ok, status: response.status, json };
}

// Si no hay respuesta en `repeatAfter` ms (o falla la conexión), manda otro pedido igual y vale el primero que llegue.
function requestWithBackup(url, signal, init, repeatAfter) {
  return new Promise((resolve, reject) => {
    let timer = 0;
    let isLast = false;
    const send = (extra) => request(url, signal, { ...init, ...extra }).then(
      (result) => { clearTimeout(timer); resolve(result); },
      (error) => (isLast || signal.aborted ? reject(error) : sendBackup()),
    );
    const sendBackup = () => {
      clearTimeout(timer);
      isLast = true;
      send({ cache: 'no-store' }); // sin esto, el navegador lo haría esperar al primero
    };
    timer = setTimeout(sendBackup, repeatAfter);
    send();
  });
}

async function getJson(url, signal, options = {}, retried = false) {
  const { isValid, isCacheable = () => true, sendReferrer = false, repeatAfter = 0 } = options;
  const saved = cache.get(url);
  if (saved && Date.now() - saved.time < CACHE_MS) return saved.json;

  const init = { referrerPolicy: sendReferrer ? 'strict-origin-when-cross-origin' : 'no-referrer' };
  const { ok, status, json } = await (repeatAfter
    ? requestWithBackup(url, signal, init, repeatAfter)
    : request(url, signal, init));
  // Audius limita los pedidos seguidos y archive.org a veces falla un momento; con una pausa corta suele alcanzar.
  if ((status === 429 || status >= 500) && !retried) {
    await pause(1500, signal);
    return getJson(url, signal, options, true);
  }
  if (!ok) throw new HttpError(status, json);
  if (json === null || (isValid && !isValid(json))) throw new HttpError(502, json);
  if (isCacheable(json)) remember(url, json);
  return json;
}

function describe(error, name) {
  if (error.status === 429) return `${name} recibió demasiados pedidos seguidos. Probá de nuevo en un minuto.`;
  if (error.status === 404) return `${name} no encontró ese contenido.`;
  if (error.status >= 500) return `${name} tiene problemas en este momento. Probá más tarde.`;
  if (error.status) return `${name} rechazó el pedido (código ${error.status}).`;
  if (globalThis.navigator?.onLine === false) return 'No hay conexión a internet.';
  // fetch rechaza con TypeError cuando no llega al servidor.
  if (error instanceof TypeError) return `No se pudo conectar con ${name}.`;
  return `${name} devolvió algo que no se pudo leer.`;
}

// Ejecuta el trabajo de una fuente con tiempo límite. Rechaza con SourceError, o con AbortError si se canceló.
async function run(sourceId, task, { signal, limitMs = SOURCE_LIMIT_MS } = {}) {
  if (signal?.aborted) throw abortError();
  const name = nameOf(sourceId);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, limitMs);
  const context = {
    deadline: Date.now() + limitMs,
    get: (url, options) => getJson(url, controller.signal, options),
    error: (message) => new SourceError(message),
  };
  try {
    const result = await task(context);
    if (signal?.aborted) throw abortError();
    return clean(result);
  } catch (error) {
    if (signal?.aborted) throw abortError();
    if (error instanceof SourceError) throw error;
    if (controller.signal.aborted) throw new SourceError(`${name} tardó demasiado en responder.`);
    if (!error.status && !(error instanceof TypeError)) console.error(`Fuente ${sourceId}:`, error);
    throw new SourceError(describe(error, name));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    controller.abort(); // corta lo que haya quedado pendiente
  }
}

// ---------- Limpieza: lo que llega de afuera no es confiable ----------

function httpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

// Varias API entregan el texto escapado para HTML: "Rock &amp; Roll".
function decodeEntities(text) {
  return text.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|(\w+));/gi, (whole, hex, dec, name) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? whole;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

// Además saca caracteres de control y los que invierten el sentido del texto.
const cleanText = (value, max = 300) => decodeEntities(String(value ?? ''))
  .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, max);

function cleanLicense(value) {
  const text = cleanText(value, 120);
  const cc = /creativecommons\.org\/(licenses|publicdomain)\/([a-z+-]+)(?:\/(\d\.\d))?/i.exec(text);
  if (cc) {
    if (cc[2].toLowerCase() === 'zero') return 'CC0';
    if (/publicdomain/i.test(cc[1] + cc[2])) return 'Dominio público';
    return `CC ${cc[2].toUpperCase()} ${cc[3] ?? ''}`.trim();
  }
  if (/^https?:/i.test(text)) return '';
  if (/all rights reserved/i.test(text)) return 'Todos los derechos reservados';
  return /\bCC (?:BY[A-Z-]*|0)/.exec(text)?.[0] ?? text;
}

const positive = (value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0);

function cleanTrack(track) {
  return {
    id: String(track.id),
    source: track.source,
    sourceId: String(track.sourceId),
    title: cleanText(track.title) || 'Sin título',
    artist: cleanText(track.artist) || 'Artista desconocido',
    album: cleanText(track.album),
    duration: positive(track.duration),
    artwork: httpsUrl(track.artwork),
    downloadable: Boolean(track.downloadable),
    license: cleanLicense(track.license),
    permalink: httpsUrl(track.permalink),
    formats: track.formats.map((format) => ({ ...format, url: httpsUrl(format.url) })).filter((format) => format.url),
  };
}

function cleanAlbum(album) {
  return {
    id: String(album.id),
    source: album.source,
    title: cleanText(album.title) || 'Sin título',
    artist: cleanText(album.artist),
    artwork: httpsUrl(album.artwork),
    year: /^\d{4}$/.test(album.year) ? album.year : '',
    license: cleanLicense(album.license),
    permalink: httpsUrl(album.permalink),
  };
}

const uniqueById = (items) => [...new Map(items.map((item) => [item.id, item])).values()];

const cleanTracks = (tracks) => uniqueById(tracks.map(cleanTrack))
  .filter((track) => track.formats.length || track.source === 'youtube');

function clean(result) {
  if (Array.isArray(result)) {
    return result[0]?.formats ? cleanTracks(result) : uniqueById(result.map(cleanAlbum));
  }
  const output = { ...result };
  if (result.title !== undefined) output.title = cleanText(result.title);
  if (result.tracks) output.tracks = cleanTracks(result.tracks);
  if (result.albums) output.albums = uniqueById(result.albums.map(cleanAlbum));
  if (result.album) output.album = cleanAlbum(result.album);
  return output;
}

// ---------- API pública ----------

const jamendoId = () => getSetting('jamendoClientId');
const youtubeKey = () => getSetting('youtubeApiKey');

// Las que necesitan clave no participan hasta que se cargue.
function isEnabled(sourceId) {
  if (getSetting('sources')?.[sourceId] === false) return false;
  if (sourceId === 'jamendo') return Boolean(jamendoId());
  if (sourceId === 'youtube') return Boolean(youtubeKey());
  return true;
}

const SEARCHERS = {
  archive: archive.search,
  audius: audius.search,
  jamendo: (ctx, query, limit) => jamendo.search(ctx, query, limit, jamendoId()),
  youtube: (ctx, query, limit) => youtube.search(ctx, query, limit, youtubeKey()),
};

export async function search(query, { limit = 20, signal, onResult } = {}) {
  const words = cleanText(query, 200);
  if (!words) return [];
  const active = SOURCES.filter((source) => isEnabled(source.id));
  return Promise.all(active.map(async ({ id }) => {
    let result;
    try {
      const { tracks, albums } = await run(id, (ctx) => SEARCHERS[id](ctx, words, limit), { signal });
      result = { source: id, tracks, albums, error: null };
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      result = { source: id, tracks: [], albums: [], error: error.message };
    }
    onResult?.(result);
    return result;
  }));
}

// La selección de archive.org rota una vez por día entre las primeras páginas.
const pageOfTheDay = (pages) => 1 + (Math.floor(Date.now() / 86400000) % pages);

const HOME_SECTIONS = [
  {
    id: 'tendencias',
    title: 'Tendencias de la semana',
    subtitle: 'Lo más escuchado en Audius',
    kind: 'tracks',
    source: 'audius',
    load: (ctx) => audius.trending(ctx, { limit: 20 }),
  },
  {
    id: 'discos-flac',
    title: 'Discos en FLAC',
    subtitle: 'Sellos libres, en calidad sin pérdida',
    kind: 'albums',
    source: 'archive',
    load: (ctx) => archive.losslessAlbums(ctx, { collection: 'netlabels', page: pageOfTheDay(3) }),
  },
  {
    id: 'recitales-flac',
    title: 'Recitales en FLAC',
    subtitle: 'Shows en vivo que los artistas permiten compartir',
    kind: 'albums',
    source: 'archive',
    load: (ctx) => archive.losslessAlbums(ctx, { collection: 'etree', sort: 'week desc' }),
  },
  {
    id: 'latino',
    title: 'Sonido latino',
    subtitle: 'Lo más escuchado del mes',
    kind: 'tracks',
    source: 'audius',
    load: (ctx) => audius.trending(ctx, { genre: 'Latin', time: 'month', limit: 20 }),
  },
  {
    id: 'jazz-flac',
    title: 'Jazz y trip hop en FLAC',
    subtitle: 'Del sello libre Dusted Wax Kingdom',
    kind: 'albums',
    source: 'archive',
    load: (ctx) => archive.losslessAlbums(ctx, { collection: 'dustedwaxkingdom' }),
  },
  {
    id: 'lofi',
    title: 'Lo-fi para acompañar',
    subtitle: 'Bases tranquilas para trabajar o estudiar',
    kind: 'tracks',
    source: 'audius',
    load: (ctx) => audius.trending(ctx, { genre: 'Lo-Fi', time: 'month', limit: 20 }),
  },
  {
    id: 'discos-audius',
    title: 'Discos independientes del mes',
    subtitle: 'Los más escuchados en Audius',
    kind: 'albums',
    source: 'audius',
    load: (ctx) => audius.trendingAlbums(ctx, { limit: 20 }),
  },
];

/** Las secciones que fallan se omiten. Rechaza solo si no se pudo cargar ninguna. */
export async function home({ signal, onSection } = {}) {
  const active = HOME_SECTIONS.filter((section) => isEnabled(section.source));
  const failures = [];
  const sections = await Promise.all(active.map(async ({ id, title, subtitle, kind, source, load }) => {
    try {
      const items = await run(source, load, { signal });
      if (!items.length) return null;
      const section = { id, title, subtitle, kind, items };
      onSection?.(section);
      return section;
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      failures.push(error);
      return null;
    }
  }));
  const loaded = sections.filter(Boolean);
  if (!loaded.length && failures.length) throw failures[0];
  return loaded;
}

// Intercala listas para que una fuente no tape a la otra.
function interleave(lists) {
  const longest = Math.max(0, ...lists.map((list) => list.length));
  return Array.from({ length: longest }, (_, i) => lists.map((list) => list[i])).flat().filter(Boolean);
}

/** Rechaza solo si no respondió ninguna fuente. */
export async function browseGenre(genreId, { limit = 30, signal } = {}) {
  const genre = GENRE_MAP.find((item) => item.id === genreId);
  if (!genre) throw new SourceError('Ese género no existe.');
  const jobs = {
    audius: (ctx) => audius.browse(ctx, genre.audius, limit),
    jamendo: (ctx) => jamendo.browse(ctx, genre.jamendo, limit, jamendoId()),
    archive: (ctx) => archive.browse(ctx, genre.archive, limit),
  };
  const active = Object.keys(jobs).filter(isEnabled);
  const outcomes = await Promise.allSettled(active.map((id) => run(id, jobs[id], { signal })));
  if (signal?.aborted) throw abortError();

  const results = outcomes.filter((outcome) => outcome.status === 'fulfilled').map((outcome) => outcome.value);
  if (!results.length && outcomes.length) throw outcomes[0].reason;
  return {
    tracks: interleave(results.map((result) => result.tracks)),
    albums: interleave(results.map((result) => result.albums)),
  };
}

export async function getAlbum(albumId, { signal } = {}) {
  const [, source, id] = /^(\w+):album:(.+)$/s.exec(albumId) ?? [];
  const loaders = {
    audius: (ctx) => audius.getAlbum(ctx, id),
    archive: (ctx) => archive.getAlbum(ctx, id),
    jamendo: (ctx) => {
      if (!jamendoId()) throw ctx.error('Para abrir discos de Jamendo cargá tu client_id en Ajustes.');
      return jamendo.getAlbum(ctx, id, jamendoId());
    },
  };
  if (!Object.hasOwn(loaders, source ?? '')) throw new SourceError('No se reconoce ese disco.');
  return run(source, loaders[source], { signal, limitMs: OPEN_LIMIT_MS });
}

// Al compartir desde el teléfono, el enlace suele llegar en medio de un texto.
function findUrl(text) {
  const [candidate] = /https?:\/\/[^\s<>"]+/i.exec(text)
    ?? /(?:[\w-]+\.)*(?:youtube\.com|youtu\.be|audius\.co|archive\.org)\/[^\s<>"]+/i.exec(text) ?? [];
  if (!candidate) return null;
  const address = candidate.replace(/[).,;:!?'»]+$/, '');
  try {
    return new URL(/^https?:/i.test(address) ? address : `https://${address}`);
  } catch {
    return null;
  }
}

export async function importFromUrl(url, { signal } = {}) {
  const link = findUrl(String(url ?? ''));
  const host = link?.hostname.toLowerCase().replace(/^www\./, '');
  const video = link && youtube.parseLink(link);

  let source;
  let task;
  if (video) {
    source = 'youtube';
    task = (ctx) => youtube.importLink(ctx, video, youtubeKey());
  } else if (host === 'audius.co') {
    source = 'audius';
    task = (ctx) => audius.importLink(ctx, link);
  } else if (host === 'archive.org') {
    source = 'archive';
    task = (ctx) => archive.importLink(ctx, link);
  } else {
    throw new SourceError('Pegá un enlace de YouTube, Audius o archive.org.');
  }

  const result = await run(source, task, { signal, limitMs: OPEN_LIMIT_MS });
  if (!result.tracks.length) throw new SourceError('Ese enlace no tiene temas que se puedan escuchar desde acá.');
  return result;
}

// ---------- Calidad ----------

const SAVER_MIN_KBPS = 96;
let tester;
const support = new Map();

function canPlay(mime) {
  if (!support.has(mime)) {
    tester ??= document.createElement('audio');
    support.set(mime, tester.canPlayType(mime) !== '');
  }
  return support.get(mime);
}

export function rankFormats(track, quality) {
  // Cada fuente ya entrega sus formatos de mejor a peor; ese orden se conserva dentro de cada grupo.
  const playable = (track?.formats ?? []).filter((format) => canPlay(format.mime));
  const lossless = playable.filter((format) => format.lossless);
  const lossy = playable.filter((format) => !format.lossless);
  // Como respaldo en los modos livianos, lo sin pérdida va del menos pesado al más pesado.
  const lightestLossless = [...lossless].sort((a, b) => a.bitrate - b.bitrate);

  if (quality === 'high') return [...lossy, ...lightestLossless];
  if (quality === 'saver') {
    const byWeight = [...lossy].sort((a, b) => a.bitrate - b.bitrate);
    const reasonable = byWeight.filter((format) => format.bitrate >= SAVER_MIN_KBPS || !format.bitrate);
    const tooLow = byWeight.filter((format) => !reasonable.includes(format)).reverse();
    return [...reasonable, ...tooLow, ...lightestLossless];
  }
  return [...lossless, ...lossy];
}
