// Biblioteca del usuario: listas, me gusta, historial y copia de seguridad en JSON.

import { getAll, get, put, del, requestResult, transaction } from './db.js';

const MAX_HISTORY = 200;
const MAX_NAME = 100;
const MAX_TEXT = 500;
const MAX_URL = 4096;

const EXPORT_FORMAT = 'spotyfree-library';
const EXPORT_VERSION = 1;
const MAX_IMPORT_BYTES = 30 * 1024 * 1024;
const MAX_IMPORT_PLAYLISTS = 1000;
const MAX_IMPORT_TRACKS = 20000; // por lista
const NOT_A_BACKUP = 'Ese archivo no es una copia de la biblioteca de SpotyFree.';

const SOURCES = ['audius', 'archive', 'jamendo', 'youtube', 'local'];

// ---- Limpieza de datos que no son confiables ----

// Controles y marcas que invierten el sentido del texto.
const UNSAFE_CHARS = /[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu;

const cleanText = (value, max = MAX_TEXT) =>
  (typeof value === 'string' ? value.replace(UNSAFE_CHARS, ' ').trim().slice(0, max) : '');

const cleanNumber = (value) =>
  (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);

function cleanDate(value) {
  const now = Date.now();
  return Number.isFinite(value) && value > 0 && value <= now ? value : now;
}

function cleanUrl(value) {
  if (typeof value !== 'string' || value.length > MAX_URL) return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

const isId = (value) =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_TEXT && !/\p{Cc}/u.test(value);

function cleanFormat(raw) {
  const url = cleanUrl(raw?.url);
  if (!url || typeof raw.mime !== 'string' || !/^audio\/[\w.+-]+(;\s*codecs="?[\w., -]+"?)?$/i.test(raw.mime)) return null;
  return {
    url,
    mime: raw.mime,
    label: cleanText(raw.label, 40),
    lossless: raw.lossless === true,
    bitrate: cleanNumber(raw.bitrate),
    size: cleanNumber(raw.size),
  };
}

/** Arma un tema nuevo solo con los campos conocidos, o devuelve null si no se puede usar. */
function cleanTrack(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const { id, source, sourceId } = raw;
  if (!SOURCES.includes(source) || !isId(id) || !isId(sourceId) || !id.startsWith(`${source}:`)) return null;
  if (source === 'youtube' && !/^[\w-]{11}$/.test(sourceId)) return null;
  const isRemote = source !== 'youtube' && source !== 'local';
  return {
    id,
    source,
    sourceId,
    title: cleanText(raw.title) || 'Sin título',
    artist: cleanText(raw.artist),
    album: cleanText(raw.album),
    duration: cleanNumber(raw.duration),
    artwork: cleanUrl(raw.artwork),
    downloadable: isRemote && raw.downloadable === true,
    license: cleanText(raw.license),
    permalink: cleanUrl(raw.permalink),
    formats: isRemote && Array.isArray(raw.formats) ? raw.formats.slice(0, 20).map(cleanFormat).filter(Boolean) : [],
  };
}

function uniqueTracks(tracks) {
  const byId = new Map();
  for (const track of tracks) {
    if (track && !byId.has(track.id)) byId.set(track.id, track);
  }
  return [...byId.values()];
}

function cleanPlaylists(raw) {
  if (!Array.isArray(raw)) return [];
  const byId = new Map();
  for (const item of raw.slice(0, MAX_IMPORT_PLAYLISTS)) {
    if (!item || typeof item !== 'object' || !Array.isArray(item.tracks)) continue;
    const id = isId(item.id) ? item.id : newId();
    if (byId.has(id)) continue;
    byId.set(id, {
      id,
      name: cleanText(item.name, MAX_NAME) || 'Lista importada',
      tracks: uniqueTracks(item.tracks.slice(0, MAX_IMPORT_TRACKS).map(cleanTrack)),
      createdAt: cleanDate(item.createdAt),
      updatedAt: cleanDate(item.updatedAt),
    });
  }
  return [...byId.values()];
}

function cleanLikes(raw) {
  if (!Array.isArray(raw)) return [];
  const byId = new Map();
  for (const item of raw.slice(0, MAX_IMPORT_TRACKS)) {
    const track = cleanTrack(item?.track);
    if (track && !byId.has(track.id)) byId.set(track.id, { id: track.id, track, likedAt: cleanDate(item.likedAt) });
  }
  return [...byId.values()];
}

async function readBackup(file) {
  if (file.size > MAX_IMPORT_BYTES) throw new Error(NOT_A_BACKUP);
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    throw new Error(NOT_A_BACKUP);
  }
  if (data?.format !== EXPORT_FORMAT || !Number.isInteger(data.version) || data.version < 1) {
    throw new Error(NOT_A_BACKUP);
  }
  if (data.version > EXPORT_VERSION) {
    throw new Error('Esa copia se hizo con una versión más nueva. Actualizá la aplicación y probá de nuevo.');
  }
  return data;
}

// randomUUID no existe si la página se abre por http desde otro equipo de la red.
function newId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

const asList = (value) => (Array.isArray(value) ? value : [value]);

// ---- Biblioteca ----

class Library extends EventTarget {
  #liked = new Set();
  #loading = null;

  /** Carga los me gusta en memoria. No rechaza: sin almacenamiento la aplicación igual puede reproducir. */
  async init() {
    try {
      await this.#load();
    } catch (error) {
      console.error('No se pudo cargar la biblioteca:', error);
    }
  }

  #load() {
    this.#loading ??= getAll('likes').then(
      (likes) => { for (const { id } of likes) this.#liked.add(id); },
      (error) => {
        this.#loading = null;
        throw error;
      },
    );
    return this.#loading;
  }

  #changed(what) {
    this.dispatchEvent(new CustomEvent('change', { detail: { what } }));
  }

  // -- Listas --

  /** Las modificadas hace menos, primero. */
  async getPlaylists() {
    return (await getAll('playlists')).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async getPlaylist(id) {
    return (await get('playlists', id)) ?? null;
  }

  async createPlaylist(name, tracks = []) {
    const now = Date.now();
    const playlist = {
      id: newId(),
      name: cleanText(name, MAX_NAME) || 'Lista nueva',
      tracks: uniqueTracks(asList(tracks)),
      createdAt: now,
      updatedAt: now,
    };
    await put('playlists', playlist);
    this.#changed('playlists');
    return playlist;
  }

  /** `change` modifica la lista y devuelve false si no hay nada para guardar. */
  async #update(id, change) {
    const saved = await transaction('playlists', 'readwrite', async (open) => {
      const playlist = await requestResult(open('playlists').get(id));
      if (!playlist) throw new Error('Esa lista ya no existe.');
      if (change(playlist) === false) return false;
      playlist.updatedAt = Date.now();
      open('playlists').put(playlist);
      return true;
    });
    if (saved) this.#changed('playlists');
  }

  renamePlaylist(id, name) {
    return this.#update(id, (playlist) => {
      const clean = cleanText(name, MAX_NAME);
      if (!clean || clean === playlist.name) return false;
      playlist.name = clean;
      return true;
    });
  }

  async deletePlaylist(id) {
    await del('playlists', id);
    this.#changed('playlists');
  }

  async addToPlaylist(id, tracks) {
    const incoming = asList(tracks);
    let added = 0;
    await this.#update(id, (playlist) => {
      const merged = uniqueTracks([...playlist.tracks, ...incoming]);
      added = merged.length - playlist.tracks.length;
      playlist.tracks = merged;
      return added > 0;
    });
    return { added, skipped: incoming.length - added };
  }

  removeFromPlaylist(id, trackId) {
    return this.#update(id, (playlist) => {
      const before = playlist.tracks.length;
      playlist.tracks = playlist.tracks.filter((track) => track.id !== trackId);
      return playlist.tracks.length !== before;
    });
  }

  moveInPlaylist(id, fromIndex, toIndex) {
    return this.#update(id, ({ tracks }) => {
      const inRange = (index) => Number.isInteger(index) && index >= 0 && index < tracks.length;
      if (!inRange(fromIndex) || !inRange(toIndex) || fromIndex === toIndex) return false;
      tracks.splice(toIndex, 0, ...tracks.splice(fromIndex, 1));
      return true;
    });
  }

  // -- Me gusta --

  isLiked(trackId) {
    return this.#liked.has(trackId);
  }

  #setLiked(id, liked) {
    if (liked) this.#liked.add(id);
    else this.#liked.delete(id);
  }

  async toggleLike(track) {
    await this.#load();
    const liked = !this.#liked.has(track.id);
    this.#setLiked(track.id, liked);
    try {
      if (liked) await put('likes', { id: track.id, track, likedAt: Date.now() });
      else await del('likes', track.id);
    } catch (error) {
      this.#setLiked(track.id, !liked);
      throw error;
    }
    this.#changed('likes');
    return liked;
  }

  /** Los más recientes, primero. */
  async getLikes() {
    const likes = await getAll('likes');
    return likes.sort((a, b) => b.likedAt - a.likedAt).map(({ track }) => track);
  }

  // -- Historial --

  async addHistory(track) {
    await transaction('history', 'readwrite', async (open) => {
      const store = open('history');
      const entry = { track, playedAt: Date.now() };
      const last = (await requestResult(store.openCursor(null, 'prev')))?.value;
      if (last?.track.id === track.id) {
        store.put({ ...entry, seq: last.seq });
        return;
      }
      store.add(entry);
      const keys = await requestResult(store.getAllKeys());
      for (const key of keys.slice(0, -MAX_HISTORY)) store.delete(key);
    });
    this.#changed('history');
  }

  /** -> Track[], del más reciente al más viejo. */
  async getHistory(limit = 30) {
    return (await getAll('history')).reverse().slice(0, limit).map(({ track }) => track);
  }

  // -- Copia de seguridad --

  async exportLibrary() {
    const [playlists, likes] = await transaction(['playlists', 'likes'], 'readonly', (open) => Promise.all([
      requestResult(open('playlists').getAll()),
      requestResult(open('likes').getAll()),
    ]));
    const data = {
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      playlists,
      likes: likes.map(({ track, likedAt }) => ({ track, likedAt })),
    };
    return new Blob([JSON.stringify(data)], { type: 'application/json' });
  }

  /** Suma lo que falta sin borrar nada. -> cantidad de listas creadas o ampliadas y de me gusta nuevos. */
  async importLibrary(file) {
    const data = await readBackup(file);
    const newPlaylists = cleanPlaylists(data.playlists);
    const newLikes = cleanLikes(data.likes);

    const counts = await transaction(['playlists', 'likes'], 'readwrite', async (open) => {
      const result = { playlists: 0, likes: 0 };

      const store = open('playlists');
      const existing = await requestResult(store.getAll());
      const byId = new Map(existing.map((playlist) => [playlist.id, playlist]));
      // Una lista hecha en otro equipo tiene otro id: se une a la que ya existe con el mismo nombre.
      const incomingIds = new Set(newPlaylists.map(({ id }) => id));
      const byName = new Map(existing
        .filter(({ id }) => !incomingIds.has(id))
        .map((playlist) => [playlist.name.toLowerCase(), playlist]));

      for (const incoming of newPlaylists) {
        const name = incoming.name.toLowerCase();
        let current = byId.get(incoming.id);
        if (!current) {
          current = byName.get(name);
          byName.delete(name); // dos listas distintas de la copia no se mezclan en una
        }
        if (!current) {
          store.put(incoming);
          result.playlists++;
          continue;
        }
        const tracks = uniqueTracks([...current.tracks, ...incoming.tracks]);
        if (tracks.length === current.tracks.length) continue;
        store.put({ ...current, tracks, updatedAt: Date.now() });
        result.playlists++;
      }

      const likes = open('likes');
      const liked = new Set(await requestResult(likes.getAllKeys()));
      for (const like of newLikes) {
        if (liked.has(like.id)) continue;
        likes.put(like);
        result.likes++;
      }
      return result;
    });

    for (const { id } of newLikes) this.#liked.add(id);
    if (counts.playlists) this.#changed('playlists');
    if (counts.likes) this.#changed('likes');
    return counts;
  }
}

export const library = new Library();
