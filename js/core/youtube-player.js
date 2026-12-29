// Reproductor oficial de YouTube incrustado. Sus reglas exigen que esté a la vista, con sus controles y anuncios
// intactos, y prohíben separar el audio o hacerlo sonar en segundo plano: este módulo no lo esconde ni lo modifica.

const API_URL = 'https://www.youtube.com/iframe_api';
const API_TIMEOUT = 15000;
const MIN_SIZE = '200px'; // mínimo que piden las reglas de YouTube

const EMBED_FORBIDDEN = 'El video no existe o su dueño no permite reproducirlo fuera de YouTube.';
const ERRORS = {
  2: 'El enlace de YouTube no es válido.',
  5: 'El reproductor de YouTube no pudo abrir este video.',
  100: 'El video ya no está en YouTube o es privado.',
  101: EMBED_FORBIDDEN,
  150: EMBED_FORBIDDEN,
  153: 'YouTube no pudo identificar esta página y rechazó el video.',
};

let apiReady = null;

function loadApi() {
  apiReady ??= new Promise((resolve, reject) => {
    if (window.YT?.Player) {
      resolve(window.YT);
      return;
    }
    const script = document.createElement('script');
    const fail = () => {
      clearTimeout(timer);
      script.remove();
      apiReady = null; // permite volver a intentar más tarde
      reject(new Error('No se pudo cargar el reproductor de YouTube. Revisá la conexión o el bloqueador de anuncios.'));
    };
    const timer = setTimeout(fail, API_TIMEOUT);
    window.onYouTubeIframeAPIReady = () => {
      clearTimeout(timer);
      resolve(window.YT);
    };
    script.src = API_URL;
    script.async = true;
    script.onerror = fail;
    document.head.append(script);
  });
  return apiReady;
}

/**
 * onEvent(tipo, detalle) recibe: 'playing', 'paused', 'waiting', 'ended', 'blocked' (el navegador exige tocar el
 * video), 'info' ({ title, author, duration }) y 'error' ({ message }).
 */
export class YouTubePlayer {
  #container;
  #onEvent;
  #player = null;
  #creating = null;
  #request = null; // { videoId, at, play } del último pedido; null si está detenido
  #started = false; // si arrancó el video: durante el anuncio previo, YouTube informa el tiempo del anuncio
  #volume = 1;

  constructor(container, onEvent) {
    this.#container = container;
    this.#onEvent = onEvent;
  }

  get position() {
    return (this.#started && this.#player?.getCurrentTime?.()) || this.#request?.at || 0;
  }

  get duration() {
    return this.#player?.getDuration?.() || 0;
  }

  async load(videoId, { at = 0, play = true } = {}) {
    const request = { videoId, at, play };
    this.#request = request;
    this.#started = false;
    let created = false;
    if (!this.#player) {
      created = !this.#creating;
      try {
        this.#creating ??= this.#create(videoId, at);
        await this.#creating;
      } catch (error) {
        this.#creating = null;
        if (this.#request === request) this.#onEvent('error', { message: error.message });
        return;
      }
    }
    if (this.#request !== request) return;
    if (created) {
      // El reproductor nació con este video ya preparado.
      if (request.play) this.#player.playVideo();
      return;
    }
    const options = { videoId, startSeconds: at };
    if (request.play) this.#player.loadVideoById(options);
    else this.#player.cueVideoById(options);
  }

  play() {
    if (this.#request) this.#request.play = true;
    this.#player?.playVideo();
  }

  pause() {
    if (this.#request) this.#request.play = false;
    this.#player?.pauseVideo();
  }

  stop() {
    this.#request = null;
    this.#started = false;
    this.#player?.stopVideo();
  }

  seek(seconds) {
    if (this.#request) this.#request.at = seconds;
    this.#player?.seekTo(seconds, true);
  }

  setVolume(volume) {
    this.#volume = volume;
    this.#player?.setVolume(Math.round(volume * 100));
  }

  async #create(videoId, at) {
    const YT = await loadApi();
    const mount = document.createElement('div');
    this.#container.append(mount);
    await new Promise((resolve, reject) => {
      const player = new YT.Player(mount, {
        width: '100%',
        height: '100%',
        videoId,
        playerVars: { playsinline: 1, start: Math.floor(at), origin: window.location.origin },
        events: {
          onReady: () => {
            clearTimeout(timer);
            this.#player = player;
            player.setVolume(Math.round(this.#volume * 100));
            resolve();
          },
          onStateChange: ({ data }) => this.#onState(YT, data),
          onAutoplayBlocked: () => this.#notify('blocked'),
          onError: ({ data }) => this.#notify('error', {
            message: ERRORS[data] ?? `YouTube no pudo reproducir el video (error ${data}).`,
          }),
        },
      });
      const timer = setTimeout(() => {
        player.destroy();
        mount.remove();
        reject(new Error('El reproductor de YouTube no respondió. Probá de nuevo en un rato.'));
      }, API_TIMEOUT);
      Object.assign(player.getIframe().style, {
        display: 'block', width: '100%', height: '100%', minWidth: MIN_SIZE, minHeight: MIN_SIZE, border: '0',
      });
    });
  }

  #notify(type, detail) {
    if (this.#request) this.#onEvent(type, detail);
  }

  #onState(YT, state) {
    const { PLAYING, PAUSED, BUFFERING, ENDED, CUED } = YT.PlayerState;
    if (state === PLAYING) this.#started = true;
    if (state === PLAYING || state === CUED) this.#reportInfo();
    if (state === PLAYING) this.#notify('playing');
    else if (state === PAUSED) this.#notify('paused');
    else if (state === BUFFERING) this.#notify('waiting');
    else if (state === ENDED) this.#notify('ended');
  }

  #reportInfo() {
    const { title = '', author = '' } = this.#player?.getVideoData?.() ?? {};
    this.#notify('info', { title, author, duration: this.duration });
  }
}
