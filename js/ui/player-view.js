// Reproductor fijo, reproductor completo (columna derecha en pantallas anchas), cola y video de YouTube.
import { h, icon, iconButton, setIcon, fmtTime, plural, perFrame, fill } from './dom.js';
import { svc, sourceName } from './services.js';
import { openPanel, closeTop, isOpen, hasSheet, onPanelsChange, openSheet, menuItem, toast } from './panels.js';
import { artwork, setArtwork, tag, likeButton, openTrackMenu, pickPlaylist, downloadTracks, downloadReason, makeSortable, keepHandleFocus, syncRows, progressRing, YOUTUBE_NOTE } from './tracks.js';

const WIDE = window.matchMedia('(min-width: 1100px)');
const root = document.documentElement;
const REPEAT = {
  off: ['repeat', 'Repetir: no'],
  all: ['repeat', 'Repetir: toda la cola'],
  one: ['repeatOne', 'Repetir: este tema'],
};

/* ---------- Dial: barra de avance ---------- */

export function createDial({ label, testid, onSeek }) {
  const bubble = h('span.dial-bubble', { 'aria-hidden': 'true' });
  const el = h('div.dial', {
    role: 'slider', tabindex: '0', 'aria-label': label, 'aria-valuemin': '0', 'aria-valuemax': '0', 'aria-valuenow': '0', testid,
  },
  h('span.dial-scale'), h('span.dial-scale.dial-lit'), h('span.dial-needle', null, bubble));
  let duration = 0;
  let position = 0;
  let dragging = false;
  let preview = 0;

  const paint = (seconds) => {
    el.style.setProperty('--p', duration ? Math.min(100, (seconds / duration) * 100).toFixed(3) : 0);
    bubble.textContent = fmtTime(seconds);
  };
  const fromEvent = (event) => {
    const box = el.getBoundingClientRect();
    return Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) * duration;
  };
  el.addEventListener('pointerdown', (event) => {
    if (!duration || event.button) return;
    dragging = true;
    el.setPointerCapture(event.pointerId);
    el.classList.add('is-dragging');
    preview = fromEvent(event);
    paint(preview);
  });
  el.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    preview = fromEvent(event);
    paint(preview);
  });
  const finish = (event) => {
    if (!dragging) return;
    dragging = false;
    el.classList.remove('is-dragging');
    if (event.type === 'pointerup') {
      position = preview;
      onSeek(preview);
    } else paint(position);
  };
  el.addEventListener('pointerup', finish);
  el.addEventListener('pointercancel', finish);
  el.addEventListener('keydown', (event) => {
    const steps = { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5, PageDown: -30, PageUp: 30 };
    let target = null;
    if (event.key in steps) target = position + steps[event.key];
    else if (event.key === 'Home') target = 0;
    else if (event.key === 'End') target = duration - 1;
    if (target === null || !duration) return;
    event.preventDefault();
    event.stopPropagation();
    onSeek(Math.max(0, Math.min(duration, target)));
  });
  return {
    el,
    set(nextPosition, nextDuration) {
      position = nextPosition || 0;
      duration = nextDuration || 0;
      el.classList.toggle('is-off', !duration);
      el.setAttribute('aria-valuemax', String(Math.round(duration)));
      el.setAttribute('aria-valuenow', String(Math.round(position)));
      el.setAttribute('aria-valuetext', `${fmtTime(position)} de ${fmtTime(duration)}`);
      if (!dragging) paint(position);
    },
  };
}

/* ---------- Vista ---------- */

export function initPlayerView() {
  const { player, downloads, library, platform } = svc;
  const bar = document.getElementById('bar');
  const now = document.getElementById('now');
  const stage = document.getElementById('yt-stage');
  const synced = []; // funciones que ponen al día botones repetidos en las dos vistas

  const act = (action) => () => action();
  const button = (name, label, action, props) => iconButton(name, label, { onclick: act(action), ...props });

  function transport(prefix) {
    const shuffle = button('shuffle', 'Aleatorio', () => player.toggleShuffle(), { testid: `${prefix}shuffle`, class: 'only-room' });
    const prev = button('prev', 'Anterior', () => player.prev(), { testid: `${prefix}prev`, class: 'only-room' });
    const play = h('button.play-btn', { testid: `${prefix}play`, 'aria-label': 'Reproducir', onclick: () => player.toggle() });
    const next = button('next', 'Siguiente', () => player.next(), { testid: `${prefix}next` });
    const repeat = button('repeat', 'Repetir', () => player.cycleRepeat(), { testid: `${prefix}repeat`, class: 'only-room' });
    synced.push(() => {
      const label = player.playing ? 'Pausar' : 'Reproducir';
      setIcon(play, player.playing ? 'pause' : 'play');
      play.setAttribute('aria-label', label);
      play.title = label;
      play.classList.toggle('is-loading', Boolean(player.loading));
      shuffle.classList.toggle('is-on', Boolean(player.shuffle));
      shuffle.setAttribute('aria-pressed', String(Boolean(player.shuffle)));
      const [name, text] = REPEAT[player.repeat] || REPEAT.off;
      setIcon(repeat, name);
      repeat.setAttribute('aria-label', text);
      repeat.title = text;
      repeat.classList.toggle('is-on', player.repeat !== 'off');
    });
    return h('div.transport', null, shuffle, prev, play, next, repeat);
  }

  function timeline(prefix) {
    const elapsed = h('span.time', { testid: `${prefix}position` });
    const total = h('span.time', { testid: `${prefix}duration` });
    const dial = createDial({ label: 'Posición del tema', testid: `${prefix}seek`, onSeek: (seconds) => player.seek(seconds) });
    return {
      el: h('div.timeline', null, elapsed, dial.el, total),
      sync() {
        const duration = player.duration || player.current?.duration || 0;
        dial.set(player.position, duration);
        elapsed.textContent = fmtTime(player.position);
        total.textContent = duration ? fmtTime(duration) : '–:––';
      },
    };
  }

  const qualitySlots = [];
  function qualitySlot(testid) {
    const slot = h('span.quality', { testid });
    qualitySlots.push(slot);
    return slot;
  }
  function syncQuality() {
    const { quality, current, engine } = player;
    qualitySlots.forEach((slot) => {
      slot.replaceChildren();
      if (!current) return;
      if (engine === 'youtube') slot.append(tag('YouTube'));
      else if (quality?.label) {
        slot.append(tag(quality.label, { lit: quality.lossless, title: quality.lossless ? 'Sin pérdida de calidad' : 'Calidad real del archivo que suena' }));
        if (quality.offline) slot.append(tag('En tu equipo', { title: 'Suena la copia descargada, sin usar datos' }));
      }
    });
  }

  /* Reproductor fijo */
  const barArt = artwork(null);
  const barTitle = h('span.bar-title');
  const barArtist = h('span.bar-artist');
  const barLine = h('span.bar-line', { 'aria-hidden': 'true' });
  const barTimeline = timeline('bar-');
  const barLike = likeButton(() => player.current, { testid: 'bar-like', class: 'bar-like' });
  const volume = h('input.range', { type: 'range', min: '0', max: '1', step: '0.01', 'aria-label': 'Volumen', testid: 'volume' });
  volume.addEventListener('input', () => player.setVolume(Number(volume.value)));
  const paintVolume = () => {
    volume.value = String(player.volume ?? 1);
    volume.style.setProperty('--fill', `${(player.volume ?? 1) * 100}%`);
  };
  synced.push(paintVolume);
  volume.addEventListener('input', paintVolume);

  bar.append(
    barLine,
    h('button.bar-main', { testid: 'mini-player', 'aria-label': 'Abrir el reproductor', onclick: () => { if (!WIDE.matches) openNow(); } },
      barArt, h('span.bar-text', null, barTitle, h('span.bar-sub', null, qualitySlot('bar-quality'), barArtist))),
    barLike,
    h('div.bar-center', null, transport('bar-'), barTimeline.el),
    h('div.bar-side', null,
      button('timer', 'Temporizador de apagado', () => openTimer(), { testid: 'bar-timer' }),
      platform.isIOS ? null : h('label.volume', null, icon('volume'), volume)));

  /* Reproductor completo */
  const nowArt = artwork(null, 'now-cover');
  const slot = h('div.now-slot', null, nowArt);
  const nowTitle = h('h2.now-title', { testid: 'now-title' });
  const nowArtist = h('p.now-artist', { testid: 'now-artist' });
  const nowSource = h('p.now-source');
  const nowTimeline = timeline('');
  const nowLike = likeButton(() => player.current);
  const nowDownload = h('button.tool', { testid: 'now-download', onclick: () => player.current && nowDownloadAction() }, icon('download'), h('span', { text: 'Descargar' }));
  const timerText = h('span', { text: 'Temporizador' });
  const timerButton = h('button.tool', { testid: 'sleep-timer', onclick: () => openTimer() }, icon('timer'), timerText);
  const queueList = h('ul.rows.queue-rows', { testid: 'queue-list' });
  const queueCount = h('span.queue-count');
  const queueScroll = h('div.queue-scroll.scroll', null, queueList);

  const nowHead = h('div.now-head', null,
    iconButton('down', 'Cerrar el reproductor', { onclick: closeTop, testid: 'now-close' }),
    h('p.now-heading', { text: 'Sonando ahora' }),
    iconButton('more', 'Más opciones', {
      testid: 'now-menu', onclick: (event) => player.current && openTrackMenu(player.current, { anchor: event.currentTarget }),
    }));
  const queueHead = h('div.queue-head', null,
    h('h3', null, 'Cola ', queueCount),
    h('button.btn.btn-small', { testid: 'queue-clear', onclick: () => { player.clearQueue(); toast('Cola vaciada.'); } }, 'Vaciar'),
    iconButton('close', 'Cerrar la cola', { class: 'queue-close', testid: 'queue-close', onclick: closeTop }));

  now.append(
    nowHead,
    slot,
    h('div.now-body', null,
      h('div.now-info', null, h('div.now-names', null, nowTitle, nowArtist), nowLike),
      h('div.now-meta', null, qualitySlot('now-quality'), nowSource),
      nowTimeline.el,
      transport(''),
      h('div.now-tools', null,
        h('button.tool', { testid: 'open-queue', class: 'tool-queue', onclick: () => openQueue() }, icon('queue'), h('span', { text: 'Cola' })),
        h('button.tool', { testid: 'now-add', onclick: (event) => player.current && pickPlaylist([player.current], { anchor: event.currentTarget }) }, icon('listAdd'), h('span', { text: 'A una lista' })),
        nowDownload,
        timerButton)),
    h('div.queue', { testid: 'queue' }, queueHead, queueScroll));

  function nowDownloadAction() {
    const track = player.current;
    const { status } = downloads.getStatus(track.id) || {};
    if (status === 'done') toast('Ya está descargado.');
    else if (status === 'queued' || status === 'downloading') downloads.cancel(track.id);
    else downloadTracks(track);
  }

  function openNow() {
    if (WIDE.matches || isOpen('now') || !player.current) return;
    now.classList.add('is-open');
    openPanel({ type: 'now', modal: true, onClose: () => now.classList.remove('is-open') });
    now.querySelector('.now-head button').focus({ preventScroll: true });
    queueMicrotask(placeStage);
  }

  function openQueue() {
    if (WIDE.matches || isOpen('queue')) return;
    now.classList.add('is-queue');
    openPanel({ type: 'queue', modal: true, onClose: () => now.classList.remove('is-queue') });
    queueList.querySelector('.is-current')?.scrollIntoView({ block: 'center' });
    placeStage();
  }

  /* Temporizador */
  function openTimer() {
    const set = (minutes) => () => {
      player.setSleepTimer(minutes);
      closeTop();
      toast(minutes ? `La música se detiene en ${plural(minutes, 'minuto', 'minutos')}.` : 'Temporizador cancelado.');
      syncTimer();
    };
    openSheet({
      title: 'Temporizador de apagado',
      testid: 'timer-sheet',
      body: h('div.menu', null,
        player.sleepTimer ? menuItem('close', 'Cancelar temporizador', set(0), { testid: 'timer-cancel', note: `Quedan ${timerLeft()}` }) : null,
        [5, 15, 30, 45, 60, 90].map((minutes) => menuItem('timer', plural(minutes, 'minuto', 'minutos'), set(minutes), { testid: `timer-${minutes}` }))),
    });
  }
  const timerLeft = () => {
    const minutes = Math.max(0, Math.ceil((player.sleepTimer - Date.now()) / 60000));
    return minutes <= 1 ? 'menos de 1 min' : `${minutes} min`;
  };
  function syncTimer() {
    const active = player.sleepTimer > Date.now();
    timerText.textContent = active ? timerLeft() : 'Temporizador';
    timerButton.classList.toggle('is-on', active);
    timerButton.setAttribute('aria-label', active ? `Temporizador de apagado, quedan ${timerLeft()}` : 'Temporizador de apagado');
    bar.querySelector('[data-testid="bar-timer"]').classList.toggle('is-on', active);
  }
  setInterval(syncTimer, 15000);

  /* Cola */
  const renderQueue = perFrame(() => keepHandleFocus(() => queueList, drawQueue));
  function drawQueue() {
    const { queue } = player;
    queueCount.textContent = queue.length ? plural(queue.length, 'tema', 'temas') : '';
    fill(queueList, ...queue.map((track, index) => {
      const row = h('li.row', { testid: 'queue-row' },
        h('button.icon-btn.row-handle', { 'aria-label': `Mover ${track.title}. Usá las flechas arriba y abajo.`, testid: 'queue-drag' }, icon('drag')),
        h('button.row-main', { testid: 'queue-play', 'aria-label': `Reproducir ${track.title}`, onclick: () => (index === player.index ? player.toggle() : player.jumpTo(index)) },
          h('span.row-art', null, artwork(track), h('span.meter', { 'aria-hidden': 'true' }, h('i'), h('i'), h('i'))),
          h('span.row-text', null,
            h('span.row-title', { text: track.title || 'Sin título' }),
            h('span.row-detail', null, h('span.row-artist', { text: track.artist || sourceName(track.source) })))),
        iconButton('close', `Quitar ${track.title} de la cola`, { testid: 'queue-remove', onclick: () => player.removeFromQueue(index) }));
      row.dataset.trackId = track.id;
      row.dataset.queueIndex = String(index);
      return row;
    }));
    syncRows(queueList);
  }
  makeSortable(queueList, (from, to) => player.moveInQueue(from, to));

  /* Video de YouTube: siempre visible, sin nada encima y de 200x200 como mínimo */
  function placeStage() {
    const active = player.engine === 'youtube' && Boolean(player.current);
    stage.classList.toggle('is-active', active);
    root.classList.toggle('yt-active', active);
    slot.classList.toggle('is-video', active);
    const inSlot = active && (WIDE.matches || isOpen('now'));
    const onTop = active && !inSlot && hasSheet();
    stage.classList.toggle('is-top', onTop);
    stage.classList.toggle('is-docked', active && !inSlot && !onTop);
    if (inSlot) {
      const box = slot.getBoundingClientRect();
      Object.assign(stage.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    } else Object.assign(stage.style, { left: '', top: '', width: '', height: '' });
    root.classList.toggle('yt-docked', active && !inSlot);
    // Las hojas y los menús usan estas medidas para no taparlo.
    const { right, bottom } = active && (inSlot || onTop) ? stage.getBoundingClientRect() : { right: 0, bottom: 0 };
    root.style.setProperty('--stage-right', `${Math.ceil(right)}px`);
    root.style.setProperty('--stage-bottom', `${Math.ceil(bottom)}px`);
  }

  /* Puesta al día */
  let shownTrack;
  let videoHint = 0;
  function syncTrack() {
    const { current } = player;
    const visible = Boolean(current);
    bar.hidden = !visible;
    now.hidden = !visible;
    root.classList.toggle('has-player', visible);
    if (!current) {
      shownTrack = null;
      if (isOpen('now')) closeTop();
      placeStage();
      return;
    }
    if (shownTrack !== current.id) {
      shownTrack = current.id;
      setArtwork(barArt, current);
      setArtwork(nowArt, current);
    }
    const artist = current.artist || 'Artista desconocido';
    barTitle.textContent = current.title || 'Sin título';
    barArtist.textContent = artist;
    nowTitle.textContent = current.title || 'Sin título';
    nowArtist.textContent = [artist, current.album].filter(Boolean).join(' · ');
    nowSource.textContent = player.engine === 'youtube' ? YOUTUBE_NOTE : sourceName(current.source);
    syncTools();
    syncQuality();
    placeStage();
  }

  function syncTools() {
    const { current } = player;
    if (!current) return;
    barLike.sync();
    nowLike.sync();
    const { status = 'none', progress = 0 } = downloads.getStatus(current.id) || {};
    const label = nowDownload.querySelector('span:last-child');
    const old = nowDownload.firstElementChild;
    const busy = status === 'queued' || status === 'downloading';
    const allowed = current.downloadable && current.source !== 'youtube' && current.source !== 'local';
    old.replaceWith(busy ? progressRing(progress) : icon(status === 'done' ? 'downloaded' : 'download'));
    label.textContent = busy ? 'Cancelar' : status === 'done' ? (current.source === 'local' ? 'Guardado' : 'Descargado') : 'Descargar';
    nowDownload.classList.toggle('is-on', status === 'done');
    nowDownload.classList.toggle('is-off', !allowed && status !== 'done');
    nowDownload.title = allowed || status === 'done' ? '' : downloadReason(current);
  }

  function syncState() {
    synced.forEach((sync) => sync());
    syncTime();
    placeStage();
    clearTimeout(videoHint);
    if (player.engine === 'youtube' && player.loading) {
      videoHint = setTimeout(() => {
        if (player.engine === 'youtube' && !player.playing) toast('Si el video no arranca solo, tocalo.');
      }, 5000);
    }
  }

  function syncTime() {
    const duration = player.duration || player.current?.duration || 0;
    barLine.style.setProperty('--p', duration ? Math.min(1, player.position / duration) : 0);
    barTimeline.sync();
    nowTimeline.sync();
  }

  player.addEventListener('trackchange', () => { syncTrack(); syncState(); });
  player.addEventListener('state', () => { syncTrack(); syncState(); });
  player.addEventListener('time', syncTime);
  player.addEventListener('queue', () => { renderQueue(); syncTrack(); syncState(); });
  player.addEventListener('quality', syncQuality);
  player.addEventListener('error', (event) => {
    const { track, message = 'No se pudo reproducir este tema.' } = event.detail || {};
    const title = track?.title || '';
    // Un título larguísimo no tiene que tapar el motivo.
    toast(title.length > 60 ? message.replace(title, `${title.slice(0, 56)}…`) : message, { kind: 'error' });
  });
  downloads.addEventListener('change', perFrame(syncTools));
  library.addEventListener('change', syncTools);
  svc.settings.onSettingChange((key) => { if (['volume', 'shuffle', 'repeat'].includes(key)) synced.forEach((sync) => sync()); });

  const replace = perFrame(placeStage);
  window.addEventListener('resize', replace);
  window.visualViewport?.addEventListener('resize', replace);
  now.addEventListener('scroll', replace, { passive: true });
  now.addEventListener('transitionend', replace);
  onPanelsChange(placeStage);
  WIDE.addEventListener('change', () => {
    // Al pasar a pantalla ancha el reproductor completo queda fijo como columna.
    if (WIDE.matches) while (now.classList.contains('is-open') || now.classList.contains('is-queue')) {
      now.classList.remove('is-open', 'is-queue');
      closeTop();
    }
    replace();
  });

  renderQueue();
  syncTrack();
  syncState();
  syncTimer();
}
