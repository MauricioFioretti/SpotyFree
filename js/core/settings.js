// Ajustes de la aplicación. Se guardan juntos en localStorage; si está bloqueado,
// siguen funcionando en memoria hasta cerrar la página.

const STORAGE_KEY = 'spotyfree:settings';
const EQ_BANDS = 10;

export const DEFAULTS = Object.freeze({
  streamQuality: 'max',
  downloadQuality: 'max',
  crossfade: 0,
  eqEnabled: false,
  eqGains: Object.freeze(new Array(EQ_BANDS).fill(0)),
  eqPreset: 'flat',
  volume: 1,
  shuffle: false,
  repeat: 'off',
  jamendoClientId: '',
  youtubeApiKey: '',
  sources: Object.freeze({ audius: true, archive: true, jamendo: true, youtube: true }),
});

// Cada validador devuelve el valor normalizado, o undefined si no sirve.
const oneOf = (...options) => (value) => (options.includes(value) ? value : undefined);
const boolean = (value) => (typeof value === 'boolean' ? value : undefined);
const text = (max) => (value) => (typeof value === 'string' ? value.trim().slice(0, max) : undefined);
const between = (min, max) => (value) =>
  (typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : undefined);

const quality = oneOf('max', 'high', 'saver');
const gain = between(-12, 12);

const VALIDATORS = {
  streamQuality: quality,
  downloadQuality: quality,
  crossfade: between(0, 12),
  eqEnabled: boolean,
  eqGains(value) {
    if (!Array.isArray(value) || value.length !== EQ_BANDS) return undefined;
    const gains = value.map(gain);
    return gains.includes(undefined) ? undefined : gains;
  },
  eqPreset: text(60),
  volume: between(0, 1),
  shuffle: boolean,
  repeat: oneOf('off', 'all', 'one'),
  jamendoClientId: text(200),
  youtubeApiKey: text(200),
  // Acepta un objeto parcial: lo que falta conserva su valor actual.
  sources(value, current) {
    if (!value || typeof value !== 'object') return undefined;
    const result = {};
    for (const id of Object.keys(DEFAULTS.sources)) {
      result[id] = typeof value[id] === 'boolean' ? value[id] : current[id];
    }
    return result;
  },
};

const copy = (value) => {
  if (Array.isArray(value)) return [...value];
  return value && typeof value === 'object' ? { ...value } : value;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function load() {
  let stored = null;
  try {
    stored = JSON.parse(localStorage.getItem(STORAGE_KEY));
  } catch {
    // Almacenamiento bloqueado o JSON roto: se usan los valores iniciales.
  }
  const result = {};
  for (const key of Object.keys(DEFAULTS)) {
    const valid = stored && typeof stored === 'object'
      ? VALIDATORS[key](stored[key], DEFAULTS[key])
      : undefined;
    result[key] = valid === undefined ? copy(DEFAULTS[key]) : valid;
  }
  return result;
}

let values = load();
const listeners = new Set();

function notify(key) {
  for (const callback of [...listeners]) {
    try {
      callback(key, copy(values[key]));
    } catch (error) {
      console.error('Falló un aviso de cambio de ajustes:', error);
    }
  }
}

export function getSetting(key) {
  return copy(values[key]);
}

/** Guarda un ajuste. Los números se llevan al rango permitido; un valor inválido se ignora y devuelve false. */
export function setSetting(key, value) {
  if (!Object.keys(DEFAULTS).includes(key)) {
    console.warn(`Ajuste desconocido: ${key}`);
    return false;
  }
  const valid = VALIDATORS[key](value, values[key]);
  if (valid === undefined) {
    console.warn(`Valor inválido para el ajuste ${key}`);
    return false;
  }
  if (same(valid, values[key])) return true;
  values[key] = valid;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(values));
  } catch {
    // Sin almacenamiento el cambio vale solo para esta sesión.
  }
  notify(key);
  return true;
}

export function onSettingChange(callback) {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

// Otra ventana de la aplicación cambió un ajuste.
globalThis.addEventListener?.('storage', (event) => {
  if (event.key !== STORAGE_KEY && event.key !== null) return;
  const previous = values;
  values = load();
  for (const key of Object.keys(DEFAULTS)) {
    if (!same(previous[key], values[key])) notify(key);
  }
});
