// Motor de reproducción. El camino normal es un <audio> nativo que recibe el archivo tal como llega, sin procesarlo;
// Web Audio interviene solo si se activa el ecualizador, y en iOS nunca.

import { canUseWebAudio, isIOS } from './platform.js';
import { getSetting, onSettingChange, setSetting } from './settings.js';
import { downloads } from './downloads.js';
import { library } from './library.js';
import { Equalizer } from './equalizer.js';
import { YouTubePlayer } from './youtube-player.js';
import { rankFormats } from '../sources/index.js';

const SESSION_KEY = 'spotyfree:session';
const POSITION_KEY = 'spotyfree:position';
const REPEAT_MODES = ['off', 'all', 'one'];
const MEDIA_EVENTS = ['loadedmetadata', 'durationchange', 'play', 'playing', 'pause', 'waiting', 'progress',
  'timeupdate', 'seeked', 'ended', 'error'];

const TICK_MS = 250;
const SAVE_MS = 5000;
const RESTART_SECONDS = 3; // "anterior" vuelve al inicio si ya pasó este tiempo
const PRELOAD_SECONDS = 90; // antelación máxima para bajar el próximo tema
const MAX_PREFETCH = 60 * 1024 * 1024; // bytes; tope para guardar el próximo tema en memoria (iOS)
const START_DELAY = 0.05; // estimación inicial de lo que tarda en arrancar un elemento ya cargado, en segundos
const WAKE_SECONDS = 5;
const START_MS = 8000; // sin respuesta al empezar; se duplica en el reintento
const STALL_MS = 12000; // sin recibir datos ni avanzar, ya empezado
const SLOW_MS = 20000; // recibe datos, pero no alcanzan para avanzar
const FROZEN_MS = 4000; // tiene datos y aun así no avanza
const MAX_CUTS = 3; // interrupciones por tema antes de pasar a un formato más liviano
const MAX_ERRORS = 5; // temas fallidos seguidos
const STALE_MS = 30000;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const isOffline = () => navigator.onLine === false;
const isStored = (track) => track.source === 'local' || downloads.getStatus(track.id).status === 'done';
const asList = (tracks) => [tracks].flat().filter(Boolean);

function shuffled(items) {
  const result = items.slice();
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function describeFormat(format, { size = format?.size, duration = 0, offline = false }) {
  return {
    label: format?.label || 'Archivo guardado',
    lossless: format?.lossless === true,
    bitrate: format?.bitrate || (size && duration ? Math.round((size * 8) / duration / 1000) : 0),
    offline,
  };
}

function remoteSources(track) {
  if (isOffline() || track.source === 'local') return [];
  if (track.source === 'youtube') {
    return [{ kind: 'youtube', quality: { label: 'YouTube', lossless: false, bitrate: 0, offline: false } }];
  }
  return rankFormats(track, getSetting('streamQuality')).map((format) => ({
    kind: 'audio', url: format.url, mime: format.mime, blob: false, quality: describeFormat(format, track),
  }));
}

async function readStored(track) {
  try {
    const [blob, saved] = await Promise.all([downloads.getBlob(track.id), downloads.getAll().catch(() => [])]);
    if (!blob) return null;
    const format = saved.find(({ id }) => id === track.id)?.format;
    const quality = describeFormat(format, { size: blob.size, duration: track.duration, offline: true });
    return { kind: 'audio', url: URL.createObjectURL(blob), blob: true, quality };
  } catch (error) {
    console.error('No se pudo leer la copia guardada:', error);
    return null;
  }
}

function releaseSources(load) {
  for (const source of load.sources ?? []) if (source.blob) URL.revokeObjectURL(source.url);
  load.sources = null;
}

// Un intento de reproducir un tema: sus fuentes en orden de preferencia y por cuál va.
const createLoad = (item) => ({
  item,
  sources: null, // null hasta que se resuelven
  pending: null, // promesa mientras se lee la copia descargada
  step: 0,
  at: 0, // última posición conocida
  synced: false, // el elemento ya está en esa posición
  running: false,
  started: false, // llegó a sonar
  direct: false, // sin ecualizador, porque por ahí falló
  rebuilt: false,
  awake: false,
  playedAt: 0,
  requestedAt: 0, // cuándo se empezó a precargar
  prefetch: null, // AbortController de la descarga anticipada (iOS)
  retries: 0,
  cuts: 0,
  deck: null,
  dropped: false,
  message: '',
});

class Deck {
  el = null;
  load = null;
  fade = 1;
  equalizer = null;
  unlocked = false;
  #node = null;
  #onEvent;

  constructor(onEvent) {
    this.#onEvent = onEvent;
    this.rebuild(null);
  }

  // Un elemento conectado a Web Audio ya no se puede soltar: cambiar de camino exige uno nuevo.
  rebuild(equalizer) {
    this.#silence();
    this.#node?.disconnect();
    const el = new Audio();
    el.preload = 'auto';
    if (equalizer) el.crossOrigin = 'anonymous';
    this.#node = equalizer?.connect(el) ?? null;
    for (const type of MEDIA_EVENTS) {
      el.addEventListener(type, () => {
        if (this.el === el) this.#onEvent(this, type);
      });
    }
    this.el = el;
    this.equalizer = equalizer;
    this.unlocked = false;
  }

  attach(load, url) {
    const previous = this.load;
    this.load = load;
    load.deck = this;
    load.synced = false;
    this.fade = 1;
    this.el.src = url;
    if (previous && previous !== load) {
      previous.deck = null;
      releaseSources(previous);
    }
  }

  clear() {
    const { load } = this;
    this.load = null;
    this.fade = 1;
    this.#silence();
    if (load) {
      load.deck = null;
      releaseSources(load);
    }
  }

  #silence() {
    if (!this.el?.hasAttribute('src')) return;
    this.el.pause();
    this.el.removeAttribute('src');
    this.el.load(); // corta la descarga en curso
  }
}

class Player extends EventTarget {
  #items = []; // en orden de reproducción
  #natural = []; // los mismos, en el orden original: es a lo que se vuelve al apagar el aleatorio
  #tracks = []; // vista pública de #items
  #index = -1;
  #wanted = false; // el usuario quiere que suene
  #loading = false;
  #engine = 'audio';
  #quality = null;
  #load = null;
  #nextLoad = null;
  #active = null;
  #standby = null; // segundo elemento para precargar; en iOS no existe
  #overlap = null;
  #handover = 0;
  #startDelay = START_DELAY;
  #failed = new Set();
  #errors = 0;
  #ticker = 0;
  #tickAt = 0;
  #frozen = 0; // ms sin avanzar
  #starved = 0; // ms sin avanzar ni recibir datos
  #lastTime = 0;
  #savedAt = 0;
  #saveTimer = 0;
  #hiddenAt = 0;
  #stale = false;
  #equalizer = null;
  #youtube = null;
  #youtubeContainer = null;
  #sleepAt = 0;
  #sleepTimeout = 0;

  init({ youtubeContainer = null } = {}) {
    if (this.#active) return;
    this.#youtubeContainer = youtubeContainer;
    const onEvent = (deck, type) => this.#onMedia(deck, type);
    this.#active = new Deck(onEvent);
    if (!isIOS) this.#standby = new Deck(onEvent);

    onSettingChange((key) => this.#onSetting(key));
    downloads.addEventListener('change', ({ detail }) => this.#onDownload(detail));
    document.addEventListener('visibilitychange', () => this.#onVisibility());
    window.addEventListener('pagehide', () => this.#flushSession());
    window.addEventListener('online', () => this.#onConnection());
    window.addEventListener('offline', () => this.#onConnection());
    for (const type of ['click', 'touchend', 'keydown']) {
      document.addEventListener(type, () => this.#unlock(), { capture: true, passive: true });
    }
    this.#setupMediaSession();
    this.#restore();
  }

  // --- Estado ---

  get current() { return this.#items[this.#index]?.track ?? null; }
  get queue() { return this.#tracks; }
  get index() { return this.#index; }
  get playing() { return this.#wanted; }
  get loading() { return this.#loading; }
  get engine() { return this.#engine; }
  get quality() { return this.#quality; }
  get volume() { return isIOS ? 1 : getSetting('volume'); } // iOS solo admite los botones del equipo
  get shuffle() { return getSetting('shuffle'); }
  get repeat() { return getSetting('repeat'); }
  get sleepTimer() { return this.#sleepAt; }

  get position() {
    const load = this.#load;
    if (!load?.running) return load?.at ?? 0;
    if (this.#engine === 'youtube') return this.#youtube.position;
    return load.synced ? this.#active.el.currentTime : load.at;
  }

  get duration() {
    const load = this.#load;
    if (!load) return 0;
    let duration = 0;
    if (load.running && this.#engine === 'youtube') duration = this.#youtube.duration;
    else if (load.running && load.synced) duration = this.#active.el.duration;
    return Number.isFinite(duration) && duration > 0 ? duration : load.item.track.duration || 0;
  }

  // --- Acciones ---

  // Sin startIndex y con el aleatorio encendido, empieza por un tema al azar.
  playTracks(tracks, startIndex) {
    const items = asList(tracks).map((track) => ({ track }));
    if (!items.length) return;
    this.#forgive();
    let index = clamp(startIndex ?? (this.shuffle ? Math.floor(Math.random() * items.length) : 0), 0, items.length - 1);
    this.#natural = items;
    this.#items = items.slice();
    if (this.shuffle) {
      this.#items = this.#shuffleAround(items[index]);
      index = 0;
    }
    this.#refreshTracks();
    this.#open(index);
    this.#queueChanged();
  }

  playNext(tracks) {
    const items = asList(tracks).map((track) => ({ track }));
    if (!items.length) return;
    if (!this.#items.length) {
      this.playTracks(tracks, 0);
      return;
    }
    const current = this.#items[this.#index];
    this.#items.splice(this.#index + 1, 0, ...items);
    this.#natural.splice(this.#natural.indexOf(current) + 1, 0, ...items);
    this.#queueChanged();
  }

  addToQueue(tracks) {
    const items = asList(tracks).map((track) => ({ track }));
    if (!items.length) return;
    const wasEmpty = !this.#items.length;
    this.#items.push(...items);
    this.#natural.push(...items);
    this.#refreshTracks();
    if (wasEmpty) this.#open(0, { play: false });
    this.#queueChanged();
  }

  toggle() {
    if (this.#wanted) this.pause();
    else this.play();
  }

  play() {
    const load = this.#load;
    if (!load) return;
    this.#forgive();
    this.#setWanted(true);
    if (this.#stale && !document.hidden && this.#engine === 'audio') {
      // iOS: al volver a la aplicación el elemento puede quedar mudo (WebKit 295518). Se cambia ahora, dentro del toque.
      this.#active.rebuild(null);
      load.running = false;
    }
    this.#stale = false;
    if (!load.running) this.#begin(load);
    else if (this.#engine === 'youtube') this.#youtube.play();
    else this.#playDeck();
    this.#emitState();
  }

  pause() {
    if (!this.#load) return;
    this.#cancelHandover();
    this.#setWanted(false);
    this.#loading = false;
    if (this.#engine === 'youtube') this.#youtube.pause();
    else this.#active.el.pause();
    this.#savePosition();
    this.#emitState();
  }

  next() {
    if (!this.#load) return;
    this.#forgive();
    const next = this.#findNext();
    if (next >= 0) this.#open(next);
    else this.#finishQueue();
  }

  prev() {
    if (!this.#load) return;
    this.#forgive();
    const previous = this.position > RESTART_SECONDS ? -1 : this.#findNext({ direction: -1 });
    if (previous >= 0) this.#open(previous);
    else this.seek(0);
  }

  jumpTo(index) {
    if (!this.#items[index]) return;
    this.#forgive();
    this.#open(index);
  }

  seek(seconds) {
    const load = this.#load;
    if (!load || !Number.isFinite(seconds)) return;
    const { duration } = this;
    const target = clamp(seconds, 0, duration > 0 ? Math.max(0, duration - 0.25) : Math.max(0, seconds));
    this.#cancelHandover();
    this.#touch();
    load.at = target;
    if (load.running && this.#engine === 'youtube') this.#youtube.seek(target);
    else if (load.running && load.synced) this.#active.el.currentTime = target;
    this.#syncPosition();
    this.#savePosition();
    this.#emit('time');
  }

  setVolume(value) {
    if (!Number.isFinite(value)) return;
    setSetting('volume', clamp(value, 0, 1));
  }

  toggleShuffle() {
    setSetting('shuffle', !this.shuffle);
  }

  cycleRepeat() {
    setSetting('repeat', REPEAT_MODES[(REPEAT_MODES.indexOf(this.repeat) + 1) % REPEAT_MODES.length]);
  }

  removeFromQueue(index) {
    const item = this.#items[index];
    if (!item) return;
    this.#items.splice(index, 1);
    this.#natural.splice(this.#natural.indexOf(item), 1);
    this.#refreshTracks();
    if (!this.#items.length) {
      this.#reset();
    } else if (index < this.#index) {
      this.#index -= 1;
    } else if (index === this.#index) {
      const isLast = index === this.#items.length;
      this.#open(isLast ? 0 : index, { play: this.#wanted && (!isLast || this.repeat === 'all') });
    }
    this.#queueChanged();
    this.#savePosition();
  }

  moveInQueue(from, to) {
    const item = this.#items[from];
    if (!item || !this.#items[to] || from === to) return;
    const current = this.#items[this.#index];
    this.#items.splice(from, 1);
    this.#items.splice(to, 0, item);
    this.#index = this.#items.indexOf(current);
    if (!this.shuffle) this.#natural = this.#items.slice();
    this.#queueChanged();
    this.#savePosition();
  }

  // Vacía lo que falta escuchar; el tema actual sigue sonando.
  clearQueue() {
    const current = this.#items[this.#index];
    if (!current) return;
    this.#items = [current];
    this.#natural = [current];
    this.#index = 0;
    this.#queueChanged();
    this.#savePosition();
  }

  setSleepTimer(minutes) {
    clearTimeout(this.#sleepTimeout);
    const delay = Number(minutes) > 0 ? minutes * 60000 : 0;
    this.#sleepAt = delay ? Date.now() + delay : 0;
    if (delay) this.#sleepTimeout = setTimeout(() => this.#sleep(), delay);
    this.#emitState();
  }

  // --- Carga y arranque ---

  // Si el tema ya está resuelto no espera nada: play() ocurre dentro del toque del usuario o del evento 'ended',
  // que es lo que exige iOS, sobre todo con la pantalla bloqueada.
  #open(index, { at = 0, play = true, overlap = null } = {}) {
    const item = this.#items[index];
    const previous = this.#load;
    this.#cancelHandover();
    let load = null;
    if (this.#nextLoad?.item === item) {
      load = this.#nextLoad;
      this.#nextLoad = null;
    } else {
      this.#dropNext();
      load = createLoad(item);
    }
    load.at = at;
    this.#index = index;
    this.#load = load;
    if (previous && !previous.deck) this.#discard(previous);
    this.#setWanted(play);
    if (play) {
      this.#begin(load, overlap);
    } else {
      this.#active.el.pause();
      this.#leaveYouTube();
      this.#loading = false;
      if (!load.sources) this.#resolve(load);
      this.#setQuality(load.sources?.[0]?.quality ?? null);
    }
    if (this.#load !== load) return; // falló al instante y ya se pasó a otro tema
    this.#emit('trackchange');
    this.#emitState();
    this.#updateMetadata();
    this.#savePosition();
  }

  #begin(load, overlap = null) {
    const { track } = load.item;
    const missesCopy = !load.started && isStored(track) && !load.sources?.some(({ quality }) => quality.offline);
    if (!load.pending && (!load.sources?.length || missesCopy)) this.#resolve(load);
    this.#loading = true;
    if (load.sources) {
      this.#start(load, overlap);
      return;
    }
    // Lo anterior sigue sonando hasta que esté la copia guardada: en segundo plano iOS no perdona un silencio.
    this.#unlock();
    load.pending.then(() => {
      if (this.#load === load && this.#wanted && !load.running) this.#start(load);
    });
  }

  // Es inmediato, salvo que haya que leer la copia descargada.
  #resolve(load) {
    const { track } = load.item;
    load.step = 0;
    releaseSources(load);
    if (!isStored(track)) {
      load.sources = remoteSources(track);
      return;
    }
    load.pending = readStored(track).then((stored) => {
      load.pending = null;
      load.sources = [...(stored ? [stored] : []), ...remoteSources(track)];
      if (load.dropped) releaseSources(load);
      else if (this.#load === load && !load.running) this.#setQuality(load.sources[0]?.quality ?? null);
    });
  }

  #start(load, overlap = null) {
    const source = load.sources[load.step];
    if (!source) {
      this.#fail(load);
      return;
    }
    load.running = true;
    this.#loading = true;
    this.#touch();
    if (source.kind === 'youtube') {
      this.#setQuality(source.quality);
      this.#startYouTube(load);
      return;
    }
    this.#leaveYouTube();
    let outgoing = null;
    if (load.deck && load.deck === this.#standby) {
      outgoing = this.#active;
      this.#active = this.#standby;
      this.#standby = outgoing;
      if (load.at > 0 && load.synced) this.#active.el.currentTime = load.at;
    } else {
      this.#attach(this.#active, load);
    }
    this.#active.fade = overlap?.fade ? 0 : 1;
    this.#applyVolume();
    if (outgoing && !load.at) load.playedAt = performance.now();
    this.#playDeck();
    if (outgoing && overlap) this.#beginOverlap(outgoing, overlap);
    else outgoing?.clear();
    this.#setQuality(source.quality);
  }

  #attach(deck, load) {
    const equalizer = this.#equalizerFor(load);
    if (deck.equalizer !== equalizer) deck.rebuild(equalizer);
    deck.attach(load, load.sources[load.step].url);
  }

  #playDeck() {
    const deck = this.#active;
    const { load } = deck;
    this.#touch();
    deck.equalizer?.resume();
    deck.el.play().then(() => {
      deck.unlocked = true;
    }, (error) => {
      if (this.#load !== load || deck.load !== load || error.name !== 'NotAllowedError') return;
      // El navegador exige un toque: queda en pausa y listo para tocar. Los demás rechazos (lo interrumpió otra
      // acción, archivo ilegible) se atienden en el evento 'error' o no son fallos.
      this.#setWanted(false);
      this.#loading = false;
      this.#emitState();
    });
  }

  // iOS solo deja sonar sin un toque a los elementos que ya se cargaron o tocaron dentro de uno.
  #unlock() {
    for (const deck of [this.#active, this.#standby]) {
      if (!deck || deck.unlocked || deck.el.hasAttribute('src')) continue;
      deck.el.load();
      deck.unlocked = true;
    }
  }

  #equalizerFor(load) {
    if (!canUseWebAudio || !getSetting('eqEnabled') || load.direct) return null;
    try {
      this.#equalizer ??= new Equalizer(getSetting('eqGains'));
    } catch (error) {
      console.error('No se pudo crear el ecualizador:', error);
    }
    return this.#equalizer;
  }

  #findNext({ direction = 1, storedOnly = isOffline() } = {}) {
    const total = this.#items.length;
    for (let step = 1; step <= total; step += 1) {
      let index = this.#index + step * direction;
      if (index < 0 || index >= total) {
        if (this.repeat === 'off') return -1;
        index = (index + total) % total;
      }
      const item = this.#items[index];
      if (this.#failed.has(item)) continue;
      if (storedOnly && !isStored(item.track)) continue;
      // Las reglas de YouTube no permiten empezar un video que no está a la vista.
      if (item.track.source === 'youtube' && document.hidden) continue;
      return index;
    }
    return -1;
  }

  #finishQueue() {
    this.#open(0, { play: false });
  }

  #reset() {
    this.#cancelHandover();
    this.#dropNext();
    this.#leaveYouTube();
    if (this.#load && !this.#load.deck) this.#discard(this.#load);
    this.#active.clear();
    this.#load = null;
    this.#index = -1;
    this.#loading = false;
    this.#setWanted(false);
    this.#setQuality(null);
    this.#updateMetadata();
    this.#emit('trackchange');
    this.#emitState();
  }

  // --- Próximo tema ---

  // Lo resuelve por adelantado, incluida la copia descargada, para que el cambio no tenga que esperar nada.
  #prepareNext() {
    const index = this.repeat === 'one' ? -1 : this.#findNext();
    const item = this.#items[index] ?? null;
    if (item && this.#nextLoad?.item === item) return;
    this.#dropNext();
    if (!item || item === this.#load?.item) return;
    this.#nextLoad = createLoad(item);
    this.#resolve(this.#nextLoad);
  }

  #dropNext() {
    if (this.#nextLoad) this.#discard(this.#nextLoad);
    this.#nextLoad = null;
  }

  #discard(load) {
    load.dropped = true;
    load.prefetch?.abort();
    if (load.deck) load.deck.clear();
    else releaseSources(load);
  }

  #preloadNext({ duration, currentTime, buffered }) {
    const next = this.#nextLoad;
    const source = next?.sources?.[next.step];
    if (this.#overlap || source?.kind !== 'audio') return;
    if (next.requestedAt) {
      // El servidor no contesta: se vuelve a pedir, cada vez con más paciencia.
      if (!next.deck || next.synced || Date.now() - next.requestedAt < START_MS * (next.retries + 1)) return;
      next.retries += 1;
    } else {
      const complete = buffered.length > 0 && buffered.end(buffered.length - 1) >= duration - 1;
      if (!source.blob && !complete && !(duration - currentTime < PRELOAD_SECONDS)) return;
    }
    next.requestedAt = Date.now();
    if (this.#standby) this.#attach(this.#standby, next);
    else if (!source.blob) this.#prefetch(next, source);
  }

  // En iOS hay un solo elemento y no puede precargar. Se baja el archivo completo para que el cambio sea inmediato:
  // con la pantalla bloqueada, unos segundos de silencio alcanzan para que el sistema detenga la aplicación.
  async #prefetch(load, source) {
    load.prefetch = new AbortController();
    try {
      const response = await fetch(source.url, { signal: load.prefetch.signal });
      if (!response.ok || Number(response.headers.get('content-length')) > MAX_PREFETCH) {
        load.prefetch.abort();
        return;
      }
      const blob = (await response.blob()).slice(0, undefined, source.mime);
      if (load.dropped || load.running || !blob.size) return;
      // El original queda detrás, por si la copia no sirviera.
      load.sources.splice(load.step, 0, { ...source, url: URL.createObjectURL(blob), blob: true });
    } catch {
      // Sin CORS o sin conexión: se reproducirá en línea, como cualquier tema.
    }
  }

  #onPreloadError(load) {
    if (load.deck.equalizer) load.direct = true;
    else load.step += 1;
    if (load.sources[load.step]?.kind === 'audio') {
      this.#attach(this.#standby, load);
      return;
    }
    // No quedan formatos: se vuelve a intentar, y a informar, cuando le toque sonar.
    this.#standby.clear();
    load.dropped = true;
    this.#nextLoad = null;
  }

  // El próximo tema arranca apenas antes del final (o bastante antes, si hay fundido) para que no quede un silencio.
  #scheduleHandover(el, load) {
    const next = this.#nextLoad;
    if (this.#handover || !next?.deck || next.deck.el.readyState < 3 || !this.#wanted) return;
    const fade = Math.min(getSetting('crossfade'), el.duration / 3, next.deck.el.duration / 3);
    const lead = Math.max(this.#startDelay, fade);
    const remaining = el.duration - el.currentTime;
    if (!next.awake && remaining <= lead + WAKE_SECONDS) {
      // El navegador duerme al elemento que lleva rato precargado, y así tarda más en arrancar: un salto lo despierta.
      next.awake = true;
      next.deck.el.currentTime = 0;
      return;
    }
    if (!(remaining <= lead + 0.6)) return;
    this.#handover = setTimeout(() => {
      this.#handover = 0;
      const left = el.duration - el.currentTime;
      const index = this.#items.indexOf(next.item);
      // Mientras tanto pudo haber una pausa, un salto u otro tema.
      if (load !== this.#load || next !== this.#nextLoad || !this.#wanted || left > lead + 0.15) return;
      if (index !== this.#findNext()) return;
      this.#open(index, { overlap: { fade: fade > 0, seconds: fade > 0 ? Math.min(fade, left) : left + 0.3 } });
    }, Math.max(0, remaining - lead) * 1000);
  }

  // Cada equipo tarda distinto en empezar a sonar: lo medido en un cambio ajusta la antelación del siguiente.
  #measureStart(load, currentTime) {
    const delay = (performance.now() - load.playedAt) / 1000 - currentTime;
    load.playedAt = 0;
    if (delay > 0 && delay < 0.3) this.#startDelay = (this.#startDelay + delay) / 2;
  }

  #cancelHandover() {
    clearTimeout(this.#handover);
    this.#handover = 0;
    this.#endOverlap();
  }

  #beginOverlap(outgoing, { fade, seconds }) {
    const startedAt = performance.now();
    const update = () => {
      const progress = clamp((performance.now() - startedAt) / (seconds * 1000), 0, 1);
      if (progress === 1) {
        this.#endOverlap();
      } else if (fade) {
        // Curva de igual potencia: el volumen percibido no cae en la mitad del cruce.
        this.#active.fade = Math.sin((progress * Math.PI) / 2);
        outgoing.fade = Math.cos((progress * Math.PI) / 2);
        this.#applyVolume();
      }
    };
    this.#overlap = { outgoing, timer: setInterval(update, 25) };
    update();
  }

  #endOverlap() {
    if (!this.#overlap) return;
    clearInterval(this.#overlap.timer);
    this.#overlap.outgoing.clear();
    this.#overlap = null;
    this.#active.fade = 1;
    this.#applyVolume();
  }

  // --- Eventos del elemento de audio ---

  #onMedia(deck, type) {
    const { el, load } = deck;
    if (!load) return;
    if (type === 'loadedmetadata') this.#onMetadata(el, load);
    if (load !== this.#load) {
      if (type === 'error' && load === this.#nextLoad) this.#onPreloadError(load);
      return;
    }
    if (this.#engine !== 'audio') return;
    switch (type) {
      case 'durationchange':
        this.#syncPosition();
        break;
      case 'play':
        // Lo reanudó el sistema, por ejemplo al terminar una llamada.
        if (!this.#wanted && !el.paused) {
          this.#setWanted(true);
          this.#emitState();
        }
        break;
      case 'pause':
        // Lo pausó el sistema: una llamada, los auriculares desconectados.
        if (this.#wanted && el.paused && !el.ended && load.running) {
          this.#cancelHandover();
          this.#setWanted(false);
          this.#loading = false;
          this.#savePosition();
          this.#emitState();
        }
        break;
      case 'playing':
        this.#onPlaying(el, load);
        break;
      case 'waiting':
        this.#onWaiting(el, load);
        break;
      case 'progress':
        this.#starved = 0;
        break;
      case 'timeupdate':
        this.#onTime(el, load);
        break;
      case 'seeked':
        this.#syncPosition();
        this.#emit('time');
        break;
      case 'ended':
        this.#onEnded();
        break;
      case 'error':
        this.#onError(el, load);
        break;
      default:
    }
  }

  #onMetadata(el, load) {
    const { track } = load.item;
    if (load.at > 0) el.currentTime = load.at;
    load.synced = true;
    if (!track.duration && Number.isFinite(el.duration)) track.duration = el.duration;
    if (load !== this.#load) return;
    this.#syncPosition();
    this.#emit('time');
  }

  #onPlaying(el, load) {
    if (!load.started) {
      load.started = true;
      // Algunas versiones de Safari ignoran el salto si llega antes de tener datos.
      if (load.at > 2 && el.currentTime < load.at - 2) el.currentTime = load.at;
      library.addHistory(load.item.track).catch(() => {});
    }
    this.#setLoading(false);
    this.#syncPosition();
    this.#prepareNext();
  }

  #onWaiting(el, load) {
    if (!this.#wanted) return;
    this.#setLoading(true);
    if (!load.started || el.seeking) return;
    load.cuts += 1;
    const [now, lighter] = [load.sources[load.step], load.sources[load.step + 1]];
    if (load.cuts < MAX_CUTS || now.blob || !(lighter?.quality.bitrate < now.quality.bitrate)) return;
    // La conexión no alcanza para este formato: mejor uno más liviano que seguir cortándose.
    load.cuts = 0;
    load.step += 1;
    this.#start(load);
  }

  #onTime(el, load) {
    const { currentTime } = el;
    if (load.synced && !el.seeking) load.at = currentTime;
    if (currentTime !== this.#lastTime && !el.seeking) {
      this.#lastTime = currentTime;
      this.#touch();
      if (!el.paused && el.readyState >= 3) this.#setLoading(false);
      if (currentTime > 2 && this.#errors) this.#forgive();
    }
    if (load.playedAt && currentTime > 0) this.#measureStart(load, currentTime);
    this.#emit('time');
    this.#autosave();
    if (this.#sleepAt && Date.now() >= this.#sleepAt) {
      this.#sleep();
      return;
    }
    this.#preloadNext(el);
    this.#scheduleHandover(el, load);
  }

  #onEnded() {
    const next = this.repeat === 'one' ? this.#index : this.#findNext();
    if (next < 0) {
      this.#finishQueue();
    } else if (next !== this.#index) {
      this.#open(next);
    } else {
      this.#load.at = 0;
      this.#setWanted(true);
      if (this.#engine === 'youtube') {
        this.#youtube.seek(0);
        this.#youtube.play();
      } else {
        this.#active.el.currentTime = 0;
        this.#playDeck();
      }
    }
  }

  #onError(el, load) {
    if (!el.error) return; // era de una carga anterior
    if (!this.#wanted) {
      // Se cortó estando en pausa: se vuelve a pedir cuando el usuario toque reproducir.
      load.running = false;
      return;
    }
    if (load.deck.equalizer) {
      // Puede ser un servidor sin CORS, que el ecualizador necesita: se prueba lo mismo por el camino directo.
      load.direct = true;
    } else if (el.error.code === MediaError.MEDIA_ERR_NETWORK && load.retries < 1) {
      load.retries += 1;
    } else {
      this.#skipSource(load);
    }
    this.#start(load);
  }

  #skipSource(load) {
    load.step += 1;
    load.retries = 0;
    load.direct = false;
  }

  #fail(load) {
    const { item } = load;
    this.#failed.add(item);
    this.#errors += 1;
    const detail = { track: item.track, message: this.#explain(load) };
    // Tras varios fallos seguidos solo vale la pena probar con lo descargado.
    const tired = this.#errors >= MAX_ERRORS;
    const next = this.#findNext({ storedOnly: tired || isOffline() });
    if (next >= 0) {
      this.#open(next);
    } else {
      if (tired) detail.message += ' Fallaron varios temas seguidos, así que se detuvo la reproducción.';
      this.#leaveYouTube();
      this.#active.el.pause();
      load.running = false;
      if (load.deck) load.deck.clear();
      else releaseSources(load);
      this.#loading = false;
      this.#setWanted(false);
      this.#emit('trackchange');
      this.#emitState();
    }
    this.#emit('error', detail);
  }

  #explain({ item: { track }, sources, message }) {
    const title = track.title ? `«${track.title}»` : 'el tema';
    if (message) return `No se pudo reproducir ${title}. ${message}`;
    if (track.source === 'local' && !sources.length) return `No se encontró el archivo de ${title} en este equipo.`;
    if (isOffline() && !isStored(track)) return `Sin conexión: ${title} no está descargado.`;
    if (!sources.length) return `Este navegador no puede reproducir el formato de ${title}.`;
    return `No se pudo reproducir ${title}.`;
  }

  // --- Vigilancia ---

  #tick() {
    const now = Date.now();
    // Si el equipo estuvo suspendido el reloj salta; ese tiempo no cuenta como atasco.
    const elapsed = Math.min(now - this.#tickAt, 2000);
    this.#tickAt = now;
    const load = this.#load;
    if (!load?.running) return;
    if (this.#engine === 'youtube') {
      load.at = this.#youtube.position;
      this.#emit('time');
      this.#autosave();
      return;
    }
    const deck = this.#active;
    this.#frozen += elapsed;
    this.#starved += elapsed;
    if (deck.el.currentTime !== this.#lastTime) {
      this.#lastTime = deck.el.currentTime;
      this.#touch();
    } else if (deck.el.readyState >= 3 && this.#frozen > FROZEN_MS && !load.rebuilt) {
      load.rebuilt = true;
      if (deck.equalizer && !deck.equalizer.running) load.direct = true;
      else deck.rebuild(deck.equalizer);
      this.#start(load);
    } else if (this.#starved > (load.synced ? STALL_MS : START_MS * (load.retries + 1))) {
      if (isOffline()) load.step = load.sources.length;
      else if (load.retries < 1) load.retries += 1;
      else this.#skipSource(load);
      this.#start(load);
    } else if (this.#frozen > SLOW_MS && load.sources[load.step + 1]) {
      this.#skipSource(load);
      this.#start(load);
    }
  }

  #touch() {
    this.#frozen = 0;
    this.#starved = 0;
  }

  #forgive() {
    this.#errors = 0;
    this.#failed.clear();
  }

  #onConnection() {
    const load = this.#load;
    if (!isOffline() && this.#wanted && this.#loading && load?.running && this.#engine === 'audio') this.#start(load);
    this.#prepareNext();
  }

  #onVisibility() {
    if (document.hidden) {
      this.#hiddenAt = Date.now();
      this.#flushSession();
    } else if (isIOS && !this.#wanted && Date.now() - this.#hiddenAt > STALE_MS) {
      this.#stale = true;
    }
    this.#prepareNext(); // con la aplicación oculta se saltan los temas de YouTube
  }

  #onDownload({ id, status }) {
    if (this.#nextLoad?.item.track.id === id && (status === 'done' || status === 'none')) this.#dropNext();
    if (this.#load && (status === 'done' || status === 'none')) this.#prepareNext();
  }

  #onSetting(key) {
    if (key === 'volume') {
      this.#applyVolume();
      this.#youtube?.setVolume(this.volume);
      this.#emitState();
    } else if (key === 'eqGains') {
      this.#equalizer?.setGains(getSetting('eqGains'));
    } else if (key === 'eqEnabled') {
      this.#switchPath();
    } else if (key === 'streamQuality') {
      this.#dropNext();
      this.#prepareNext();
    } else if (key === 'repeat') {
      this.#prepareNext();
      this.#emitState();
    } else if (key === 'shuffle') {
      this.#reorder();
      this.#emitState();
    }
  }

  // Al activar o desactivar el ecualizador hay que recargar el tema en la misma posición.
  #switchPath() {
    if (!canUseWebAudio) return;
    const load = this.#load;
    this.#cancelHandover();
    this.#dropNext();
    if (load?.running && this.#engine === 'audio') {
      load.at = this.position;
      load.direct = false;
      if (this.#wanted) this.#start(load);
      else load.running = false;
    }
    if (!getSetting('eqEnabled') && this.#equalizer) {
      for (const deck of [this.#active, this.#standby]) if (deck.equalizer) deck.rebuild(null);
      this.#equalizer.close();
      this.#equalizer = null;
    }
    this.#prepareNext();
  }

  // --- YouTube ---

  #startYouTube(load) {
    if (!this.#youtubeContainer) {
      load.message = 'No hay dónde mostrar el reproductor de YouTube.';
      load.step += 1;
      this.#start(load);
      return;
    }
    this.#active.clear();
    this.#engine = 'youtube';
    this.#youtube ??= new YouTubePlayer(this.#youtubeContainer, (type, detail) => this.#onYouTube(type, detail));
    this.#youtube.setVolume(this.volume);
    this.#youtube.load(load.item.track.sourceId, { at: load.at, play: this.#wanted });
  }

  #leaveYouTube() {
    if (this.#engine !== 'youtube') return;
    this.#engine = 'audio';
    this.#youtube.stop();
  }

  #onYouTube(type, detail) {
    const load = this.#load;
    if (this.#engine !== 'youtube' || !load?.running) return;
    if (type === 'playing') {
      if (!load.started) library.addHistory(load.item.track).catch(() => {});
      load.started = true;
      this.#forgive();
      this.#loading = false;
      if (!this.#wanted) this.#setWanted(true);
      this.#emitState();
      this.#prepareNext();
    } else if (type === 'paused' || type === 'blocked') {
      this.#loading = false;
      this.#setWanted(false);
      this.#emitState();
    } else if (type === 'waiting') {
      this.#setLoading(true);
    } else if (type === 'info') {
      this.#completeTrack(load.item.track, detail);
    } else if (type === 'ended') {
      this.#onEnded();
    } else if (type === 'error') {
      load.message = detail.message;
      load.step += 1;
      this.#start(load);
    }
  }

  #completeTrack(track, { title, author, duration }) {
    const before = JSON.stringify(track);
    track.title ||= title;
    track.artist ||= author;
    track.duration ||= duration;
    if (JSON.stringify(track) === before) return;
    this.#emit('trackchange');
    this.#queueChanged();
  }

  // --- Avisos ---

  #emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  #emitState() {
    this.#syncSession();
    this.#emit('state');
  }

  #setLoading(loading) {
    if (this.#loading === loading) return;
    this.#loading = loading;
    this.#emitState();
  }

  #setWanted(wanted) {
    clearInterval(this.#ticker);
    this.#wanted = wanted;
    if (!wanted) return;
    this.#touch();
    this.#tickAt = Date.now();
    this.#ticker = setInterval(() => this.#tick(), TICK_MS);
  }

  #setQuality(quality) {
    if (JSON.stringify(quality) === JSON.stringify(this.#quality)) return;
    this.#quality = quality;
    this.#emit('quality');
  }

  #applyVolume() {
    if (isIOS) return;
    for (const deck of [this.#active, this.#standby]) deck.el.volume = clamp(this.volume * deck.fade, 0, 1);
  }

  #sleep() {
    clearTimeout(this.#sleepTimeout);
    this.#sleepAt = 0;
    if (this.#wanted) this.pause();
    else this.#emitState();
  }

  // --- Cola y sesión ---

  #shuffleAround(first) {
    return [first, ...shuffled(this.#natural.filter((item) => item !== first))];
  }

  // Cambia el orden de lo que sigue sin tocar el tema actual.
  #reorder() {
    const current = this.#items[this.#index];
    if (!current) return;
    this.#items = this.shuffle ? this.#shuffleAround(current) : this.#natural.slice();
    this.#index = this.#items.indexOf(current);
    this.#queueChanged();
    this.#savePosition();
  }

  #refreshTracks() {
    this.#tracks = this.#items.map(({ track }) => track);
  }

  #queueChanged() {
    this.#refreshTracks();
    this.#emit('queue');
    clearTimeout(this.#saveTimer);
    this.#saveTimer = setTimeout(() => this.#saveQueue(), 400);
    this.#prepareNext();
  }

  #saveQueue() {
    clearTimeout(this.#saveTimer);
    this.#saveTimer = 0;
    const places = new Map(this.#natural.map((item, place) => [item, place]));
    this.#store(SESSION_KEY, {
      tracks: this.#natural.map(({ track }) => track),
      order: this.#items.map((item) => places.get(item)),
    });
  }

  #savePosition() {
    this.#savedAt = Date.now();
    this.#store(POSITION_KEY, { index: this.#index, position: this.position });
  }

  #autosave() {
    if (Date.now() - this.#savedAt < SAVE_MS) return;
    this.#savePosition();
    this.#syncPosition();
  }

  #flushSession() {
    if (this.#saveTimer) this.#saveQueue();
    this.#savePosition();
  }

  #store(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Sin espacio o almacenamiento bloqueado: la sesión no se recuerda, pero todo sigue funcionando.
    }
  }

  #restore() {
    try {
      const { tracks, order } = JSON.parse(localStorage.getItem(SESSION_KEY)) ?? {};
      const { index = 0, position = 0 } = JSON.parse(localStorage.getItem(POSITION_KEY)) ?? {};
      if (!tracks?.length || order?.length !== tracks.length) return;
      this.#natural = tracks.map((track) => ({ track }));
      this.#items = order.map((place) => this.#natural[place]);
      if (this.#items.includes(undefined)) throw new Error('orden dañado');
      this.#refreshTracks();
      this.#open(clamp(index, 0, tracks.length - 1), { at: Math.max(0, position), play: false });
      this.#emit('queue');
      this.#prepareNext();
    } catch (error) {
      console.warn('No se pudo recuperar la sesión anterior:', error);
      this.#items = [];
      this.#natural = [];
      this.#tracks = [];
      this.#index = -1;
      this.#load = null;
    }
  }

  // --- Pantalla bloqueada y teclas multimedia ---

  #setupMediaSession() {
    const session = navigator.mediaSession;
    if (!session) return;
    const actions = {
      play: () => this.play(),
      pause: () => this.pause(),
      stop: () => this.pause(),
      previoustrack: () => this.prev(),
      nexttrack: () => this.next(),
      seekto: ({ seekTime }) => this.seek(seekTime),
    };
    if (!isIOS) {
      // En iOS estos dos ocupan el lugar de los botones de anterior y siguiente.
      actions.seekbackward = ({ seekOffset }) => this.seek(this.position - (seekOffset || 10));
      actions.seekforward = ({ seekOffset }) => this.seek(this.position + (seekOffset || 10));
    }
    for (const [action, handler] of Object.entries(actions)) {
      try {
        session.setActionHandler(action, handler);
      } catch {
        // Este navegador no conoce la acción.
      }
    }
  }

  // Con YouTube manda la sesión de su propio reproductor.
  get #ownsSession() {
    return Boolean(navigator.mediaSession && this.current && this.#engine === 'audio');
  }

  #updateMetadata() {
    const session = navigator.mediaSession;
    if (!session) return;
    if (!this.#ownsSession) {
      session.metadata = null;
      return;
    }
    const track = this.current;
    const show = (artwork) => {
      session.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist,
        album: track.album,
        artwork: artwork ? [{ src: artwork, sizes: '512x512' }] : [],
      });
    };
    show(track.artwork || document.querySelector('link[rel="apple-touch-icon"]')?.href);
    if (!isStored(track)) return;
    downloads.getArtworkUrl(track.id).then((url) => {
      if (url && this.current === track && this.#ownsSession) show(url);
    }).catch(() => {});
  }

  #syncSession() {
    const session = navigator.mediaSession;
    if (!session) return;
    if (this.#ownsSession) session.playbackState = this.#wanted ? 'playing' : 'paused';
    else session.playbackState = 'none';
    this.#syncPosition();
  }

  #syncPosition() {
    const session = navigator.mediaSession;
    if (!this.#ownsSession || !session.setPositionState) return;
    const { duration } = this;
    if (!(duration > 0)) return;
    try {
      session.setPositionState({ duration, playbackRate: 1, position: clamp(this.position, 0, duration) });
    } catch {
      // Un estado rechazado solo deja de mover la barra de la pantalla bloqueada.
    }
  }
}

export const player = new Player();
