// Carga los módulos de la aplicación por separado. Si uno falla, el resto sigue andando
// y la interfaz recibe un reemplazo que no rompe nada.

export const svc = {};
export const failures = []; // [{ name, label, message }]

const DEFAULT_SETTINGS = {
  streamQuality: 'max', downloadQuality: 'max', crossfade: 0, eqEnabled: false,
  eqGains: Array(10).fill(0), eqPreset: 'flat', volume: 1, shuffle: false, repeat: 'off',
  jamendoClientId: '', youtubeApiKey: '',
  sources: { audius: true, archive: true, jamendo: true, youtube: true },
};

const SOURCE_NAMES = {
  archive: 'Internet Archive', audius: 'Audius', jamendo: 'Jamendo', youtube: 'YouTube', local: 'Archivo propio',
};

function settingsFallback() {
  const values = { ...DEFAULT_SETTINGS };
  const callbacks = new Set();
  return {
    DEFAULTS: DEFAULT_SETTINGS,
    getSetting: (key) => values[key],
    setSetting(key, value) { values[key] = value; callbacks.forEach((cb) => cb(key, value)); },
    onSettingChange(cb) { callbacks.add(cb); return () => callbacks.delete(cb); },
  };
}

const unavailable = (what) => async () => { throw new Error(`${what} no está disponible. Recargá la aplicación.`); };

function libraryFallback() {
  const fail = unavailable('La biblioteca');
  return Object.assign(new EventTarget(), {
    init: async () => {}, getPlaylists: async () => [], getPlaylist: async () => null,
    createPlaylist: fail, renamePlaylist: fail, deletePlaylist: fail, addToPlaylist: fail,
    removeFromPlaylist: fail, moveInPlaylist: fail, toggleLike: fail, isLiked: () => false,
    getLikes: async () => [], addHistory: async () => {}, getHistory: async () => [],
    exportLibrary: fail, importLibrary: fail,
  });
}

function downloadsFallback() {
  const fail = unavailable('El módulo de descargas');
  return Object.assign(new EventTarget(), {
    init: async () => {}, enqueue: () => 0, cancel() {}, remove: fail,
    getStatus: () => ({ status: 'none', progress: 0, error: null }),
    getAll: async () => [], getBlob: async () => null, getArtworkUrl: async () => null,
    saveToDevice: fail, importFiles: fail,
    getUsage: async () => ({ used: 0, quota: 0, persisted: false }), requestPersistence: async () => false,
  });
}

function playerFallback() {
  const player = Object.assign(new EventTarget(), {
    current: null, queue: [], index: -1, playing: false, loading: false, position: 0, duration: 0,
    volume: 1, shuffle: false, repeat: 'off', engine: 'audio', quality: null, sleepTimer: 0, init() {},
  });
  const complain = () => player.dispatchEvent(new CustomEvent('error', {
    detail: { track: null, message: 'El reproductor no se pudo cargar. Recargá la aplicación.' },
  }));
  for (const name of ['playTracks', 'playNext', 'addToQueue', 'toggle', 'play', 'pause', 'next', 'prev', 'jumpTo',
    'seek', 'setVolume', 'toggleShuffle', 'cycleRepeat', 'removeFromQueue', 'moveInQueue', 'clearQueue', 'setSleepTimer']) {
    player[name] = complain;
  }
  return player;
}

function sourcesFallback() {
  const fail = unavailable('El buscador');
  return {
    SOURCES: [], GENRES: [], search: fail, home: fail, browseGenre: fail, getAlbum: fail, importFromUrl: fail,
    rankFormats: (track) => track.formats || [],
  };
}

async function load(name, label, path, fallback) {
  try {
    return await import(path);
  } catch (error) {
    console.error(`No se pudo cargar ${path}`, error);
    failures.push({ name, label, message: String(error && error.message) });
    return fallback();
  }
}

export async function loadServices() {
  const [settings, platform, library, downloads, sources, player, pwa, eq] = await Promise.all([
    load('settings', 'los ajustes', '../core/settings.js', settingsFallback),
    load('platform', 'la detección del equipo', '../core/platform.js',
      () => ({ isIOS: false, isStandalone: false, canUseWebAudio: false })),
    load('library', 'la biblioteca', '../core/library.js', () => ({ library: libraryFallback() })),
    load('downloads', 'las descargas', '../core/downloads.js', () => ({ downloads: downloadsFallback() })),
    load('sources', 'el buscador', '../sources/index.js', sourcesFallback),
    load('player', 'el reproductor', '../core/player.js', () => ({ player: playerFallback() })),
    load('pwa', 'la instalación', '../core/pwa.js', () => ({
      registerServiceWorker() {}, canInstall: () => false, promptInstall: async () => false, onInstallChange: () => () => {},
    })),
    load('equalizer', 'el ecualizador', '../core/equalizer.js', () => ({ EQ_BANDS: [], EQ_PRESETS: [] })),
  ]);
  Object.assign(svc, {
    settings, platform, sources, pwa, eq,
    library: library.library, downloads: downloads.downloads, player: player.player,
  });

  // Si la base de datos no abre (por ejemplo, en modo privado), se sigue sin biblioteca guardada.
  for (const [name, label, fallback] of [
    ['library', 'la biblioteca', libraryFallback],
    ['downloads', 'las descargas', downloadsFallback],
  ]) {
    try {
      await withTimeout(svc[name].init(), 6000);
    } catch (error) {
      console.error(`No se pudo iniciar ${name}`, error);
      failures.push({ name, label, message: String(error && error.message) });
      svc[name] = fallback();
    }
  }
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Tardó demasiado en responder')), ms); }),
  ]).finally(() => clearTimeout(timer));
}

export function sourceName(id) {
  if (id === 'local') return SOURCE_NAMES.local;
  const known = (svc.sources?.SOURCES || []).find((source) => source.id === id);
  return known?.name || SOURCE_NAMES[id] || id;
}
