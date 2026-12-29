// Piezas compartidas por todas las pantallas: carátulas, filas de temas, menú de cada tema y acciones.
import { h, icon, iconButton, setIcon, safeHttps, fmtTime, fmtBytes, plural, errorText, perFrame } from './dom.js';
import { svc, sourceName } from './services.js';
import { openSheet, menuItem, closeTop, promptDialog, toast } from './panels.js';

export const YOUTUBE_NOTE = 'No se descarga. Puede tener anuncios.';

/* ---------- Carátulas ---------- */

export function artwork(item, className = '') {
  const box = h('div.art', { 'aria-hidden': 'true', class: className }, icon(item?.year !== undefined ? 'disc' : 'note'));
  setArtwork(box, item);
  return box;
}

export function setArtwork(box, item) {
  box.querySelectorAll('img').forEach((img) => img.remove());
  const token = {};
  box.artToken = token;
  if (!item) return;
  const put = (src, next) => {
    if (box.artToken !== token) return;
    const img = h('img', { alt: '', decoding: 'async', loading: 'lazy', referrerpolicy: 'no-referrer', draggable: 'false' });
    img.addEventListener('error', () => { img.remove(); next?.(); });
    img.src = src;
    box.append(img);
  };
  const remote = safeHttps(item.artwork);
  const saved = item.source === 'local' || svc.downloads.getStatus(item.id)?.status === 'done';
  if (!saved) {
    if (remote) put(remote);
    return;
  }
  Promise.resolve(svc.downloads.getArtworkUrl(item.id)).catch(() => null).then((url) => {
    if (url) put(url, () => remote && put(remote));
    else if (remote) put(remote);
  });
}

/* ---------- Etiquetas de calidad ---------- */

export function tag(text, { lit = false, title } = {}) {
  return h('span.tag', { class: lit ? 'is-lit' : '', title }, text);
}

export function qualityTag(track) {
  if (track.source === 'youtube') return tag('YouTube', { title: 'Suena en el reproductor oficial de YouTube' });
  const best = track.formats?.[0];
  if (best?.label) return tag(best.label, { lit: best.lossless, title: best.lossless ? 'Sin pérdida de calidad' : 'Calidad del archivo' });
  return track.source === 'local' ? tag('Propio', { title: 'Archivo tuyo' }) : null;
}

/* ---------- Filas de temas ---------- */

/** number reemplaza la carátula (en un disco todas son iguales); mainArtist evita repetir al artista del disco. */
export function trackRow(track, { onPlay, menuExtras, showSource = false, format = null, handle = false, note = '', number = 0, mainArtist = '' }) {
  const isVideo = track.source === 'youtube';
  const names = number ? [track.artist === mainArtist ? '' : track.artist] : [track.artist || 'Artista desconocido', track.album];
  const detail = names.filter(Boolean).join(' · ');
  const main = h('button.row-main', {
    testid: 'track-play', 'aria-label': `Reproducir ${track.title}, de ${track.artist || 'artista desconocido'}`,
    onclick: () => onPlay(),
  },
  h('span.row-art', { class: number ? 'row-number' : '' }, number ? h('span', { text: number }) : artwork(track),
    h('span.meter', { 'aria-hidden': 'true' }, h('i'), h('i'), h('i'))),
  h('span.row-text', null,
    h('span.row-title', { text: track.title || 'Sin título' }),
    h('span.row-detail', null,
      format ? tag(format.label, { lit: format.lossless }) : qualityTag(track),
      h('span.row-artist', { text: showSource ? `${detail} · ${sourceName(track.source)}` : detail })),
    isVideo || note ? h('span.row-note', { text: note || YOUTUBE_NOTE }) : null));

  const row = h('li.row', { testid: 'track-row' },
    handle ? h('button.icon-btn.row-handle', {
      'aria-label': `Mover ${track.title}. Usá las flechas arriba y abajo.`, testid: 'track-drag',
    }, icon('drag')) : null,
    main,
    h('span.row-status', { testid: 'track-status' }),
    h('span.row-time', { text: track.duration ? fmtTime(track.duration) : '' }),
    iconButton('more', `Más opciones para ${track.title}`, {
      class: 'row-more', testid: 'track-menu',
      onclick: (event) => openTrackMenu(track, { anchor: event.currentTarget, extras: menuExtras?.() }),
    }));
  row.dataset.trackId = track.id;
  return row;
}

/** Lista de temas: tocar uno reproduce la lista completa desde ahí. */
export function trackList(tracks, options = {}) {
  const list = h('ul.rows', { testid: options.testid || 'track-list', class: options.className || '' });
  tracks.forEach((track, index) => {
    list.append(trackRow(track, {
      ...options,
      format: options.formats?.get(track.id),
      number: options.numbered ? index + 1 : 0,
      menuExtras: options.extras ? () => options.extras(track, index) : null,
      onPlay: () => playFrom(tracks, index),
    }));
  });
  syncRows(list);
  return list;
}

/** Debe correr dentro del toque: iOS bloquea el sonido si hay una espera antes. */
export function playFrom(tracks, index = 0) {
  const { player } = svc;
  const track = tracks[index];
  if (player.current && track && player.current.id === track.id && sameQueue(tracks)) player.toggle();
  else player.playTracks(tracks, index);
}

function sameQueue(tracks) {
  const { queue } = svc.player;
  return queue?.length === tracks.length && tracks.every((track) => queue.some((other) => other.id === track.id));
}

/** Pone al día todas las filas visibles: tema que suena, me gusta y descarga. */
export function syncRows(root = document) {
  const { player, downloads } = svc;
  const currentId = player.current?.id;
  root.querySelectorAll('[data-track-id]').forEach((row) => {
    const id = row.dataset.trackId;
    const isCurrent = id === currentId && !row.dataset.queueIndex;
    row.classList.toggle('is-current', isCurrent || row.dataset.queueIndex === String(player.index));
    row.classList.toggle('is-playing', player.playing);
    const slot = row.querySelector('.row-status');
    if (!slot) return;
    const { status = 'none', progress = 0 } = downloads.getStatus(id) || {};
    const step = status === 'downloading' ? Math.round(progress * 20) : 0;
    const key = `${status}:${step}`;
    if (slot.dataset.key === key) return;
    slot.dataset.key = key;
    slot.replaceChildren();
    if (status === 'done') slot.append(icon('downloaded', 'is-lit'), h('span.sr', { text: 'Descargado' }));
    else if (status === 'queued' || status === 'downloading') slot.append(progressRing(progress), h('span.sr', { text: 'Descargando' }));
    else if (status === 'error') slot.append(icon('alert', 'is-danger'), h('span.sr', { text: 'La descarga falló' }));
  });
}

export function progressRing(progress) {
  const ring = h('span.ring');
  ring.style.setProperty('--ring', `${Math.round((progress || 0) * 100)}%`);
  return ring;
}

export function watchRows() {
  const sync = perFrame(() => syncRows());
  for (const name of ['trackchange', 'state', 'queue']) svc.player.addEventListener(name, sync);
  svc.downloads.addEventListener('change', sync);
}

/* ---------- Tarjetas y estantes ---------- */

export function albumCard(album) {
  return h('li.card', null,
    h('a.card-link', { href: `#/disco/${encodeURIComponent(album.id)}`, testid: 'album-card' },
      artwork({ ...album, year: album.year || '' }),
      h('span.card-title', { text: album.title || 'Sin título' }),
      h('span.card-sub', { text: [album.artist, album.year].filter(Boolean).join(' · ') || sourceName(album.source) })));
}

export function trackCard(track, onPlay, { withQuality = false } = {}) {
  const card = h('li.card', { testid: 'track-card' },
    h('button.card-link', { onclick: onPlay, 'aria-label': `Reproducir ${track.title}, de ${track.artist || 'artista desconocido'}` },
      h('span.card-art', null, artwork(track), h('span.meter', { 'aria-hidden': 'true' }, h('i'), h('i'), h('i'))),
      h('span.card-title', { text: track.title || 'Sin título' }),
      h('span.card-sub', { text: track.artist || sourceName(track.source) }),
      withQuality ? qualityTag(track) : null));
  card.dataset.trackId = track.id;
  return card;
}

export function section(title, subtitle, content, action) {
  return h('section.block', null,
    h('div.block-head', null,
      h('div', null, h('h2', { text: title }), subtitle ? h('p.block-sub', { text: subtitle }) : null),
      action || null),
    content);
}

/* ---------- Estados ---------- */

export function emptyState({ iconName = 'note', title, text, actions = [], testid }) {
  return h('div.empty', { testid },
    icon(iconName), h('h2.empty-title', { text: title }), text ? h('p', { text }) : null,
    actions.length ? h('div.empty-actions', null, actions) : null);
}

export function skeletonRows(count = 6) {
  return h('ul.rows.is-loading', { 'aria-label': 'Cargando', testid: 'loading' }, Array.from({ length: count }, () =>
    h('li.row', { 'aria-hidden': 'true' }, h('span.row-main', null,
      h('span.bone.bone-art'), h('span.row-text', null, h('span.bone.bone-title'), h('span.bone.bone-sub'))))));
}

export function skeletonCards(count = 6) {
  return h('ul.shelf.is-loading', { 'aria-label': 'Cargando' }, Array.from({ length: count }, () =>
    h('li.card', { 'aria-hidden': 'true' }, h('span.bone.bone-cover'), h('span.bone.bone-title'), h('span.bone.bone-sub'))));
}

/** El historial guarda cada escucha; acá interesa cada tema una sola vez, en su última escucha. */
export async function recentTracks(limit) {
  const plays = await svc.library.getHistory(200);
  return [...new Map(plays.map((track) => [track.id, track])).values()].slice(0, limit);
}

/* ---------- Acciones ---------- */

// El módulo de descargas solo informa identificadores: acá se recuerda qué tema es cada uno mientras baja.
export const pendingDownloads = new Map();

export function downloadTracks(input) {
  const tracks = Array.isArray(input) ? input : [input];
  const allowed = tracks.filter((track) => track.downloadable && track.source !== 'youtube' && track.source !== 'local');
  if (!allowed.length) {
    toast(tracks.length > 1 ? 'Ninguno de estos temas se puede descargar.' : downloadReason(tracks[0]));
    return 0;
  }
  allowed.forEach((track) => {
    if (svc.downloads.getStatus(track.id)?.status !== 'done') pendingDownloads.set(track.id, track);
  });
  const count = svc.downloads.enqueue(allowed);
  Promise.resolve(svc.downloads.requestPersistence()).catch(() => {});
  if (!count) toast('Ya está descargado.');
  else if (tracks.length === 1) toast('Descargando. Lo vas a encontrar en Biblioteca, Descargas.');
  else {
    const left = tracks.length - allowed.length;
    const quality = svc.settings.getSetting('downloadQuality');
    const sizes = allowed.map((track) => svc.sources.rankFormats(track, quality)[0]?.size || 0);
    const size = count === allowed.length && sizes.every(Boolean) ? ` (${fmtBytes(sizes.reduce((sum, value) => sum + value, 0))})` : '';
    toast(`Descargando ${plural(count, 'tema', 'temas')}${size}.${left ? ` ${left} no se pueden descargar.` : ''}`);
  }
  return count;
}

export function downloadReason(track) {
  if (track.source === 'youtube') return 'YouTube no permite descargar.';
  if (track.source === 'local') return 'Ya está guardado en este equipo.';
  return 'El artista no habilitó la descarga de este tema.';
}

export async function toggleLike(track) {
  try {
    const liked = await svc.library.toggleLike(track);
    toast(liked ? 'Agregado a Me gusta.' : 'Quitado de Me gusta.');
    return liked;
  } catch (error) {
    toast(errorText(error), { kind: 'error' });
    return svc.library.isLiked(track.id);
  }
}

export function likeButton(getTrack, props = {}) {
  const button = iconButton('heart', 'Me gusta', { testid: 'like', 'aria-pressed': 'false', ...props, onclick: () => {
    const track = getTrack();
    if (track) toggleLike(track);
  } });
  button.sync = () => {
    const track = getTrack();
    const liked = Boolean(track && svc.library.isLiked(track.id));
    button.setAttribute('aria-pressed', String(liked));
    button.classList.toggle('is-on', liked);
    setIcon(button, liked ? 'heartFull' : 'heart');
  };
  return button;
}

export async function createPlaylist(tracks = [], suggested = '') {
  const name = await promptDialog({
    title: 'Nueva lista', label: 'Nombre de la lista', value: suggested, action: 'Crear lista', placeholder: 'Para manejar, Domingo…',
  });
  if (!name) return null;
  try {
    const playlist = await svc.library.createPlaylist(name, tracks);
    toast(tracks.length ? `Se creó ${name} con ${plural(tracks.length, 'tema', 'temas')}.` : `Se creó ${name}.`);
    return playlist;
  } catch (error) {
    toast(errorText(error), { kind: 'error' });
    return null;
  }
}

export async function pickPlaylist(tracks, { anchor, suggested } = {}) {
  let playlists = [];
  try {
    playlists = await svc.library.getPlaylists();
  } catch (error) {
    toast(errorText(error), { kind: 'error' });
    return;
  }
  const add = async (playlist) => {
    closeTop();
    try {
      const { added, skipped } = await svc.library.addToPlaylist(playlist.id, tracks);
      if (!added) toast(tracks.length === 1 ? `Ya estaba en ${playlist.name}.` : `Todos ya estaban en ${playlist.name}.`);
      else toast(`${tracks.length === 1 ? 'Agregado' : plural(added, 'tema agregado', 'temas agregados')} a ${playlist.name}.${skipped && added ? ` ${skipped} ya estaban.` : ''}`);
    } catch (error) {
      toast(errorText(error), { kind: 'error' });
    }
  };
  openSheet({
    title: 'Agregar a una lista',
    testid: 'playlist-picker',
    anchor,
    body: h('div.menu', null,
      menuItem('plus', 'Nueva lista', () => createPlaylist(tracks, suggested), { testid: 'picker-create' }),
      playlists.map((playlist) => menuItem('library', playlist.name, () => add(playlist), {
        note: plural(playlist.tracks.length, 'tema', 'temas'), testid: 'picker-playlist',
      }))),
  });
}

export function openTrackMenu(track, { anchor, extras = [] } = {}) {
  const { player, library, downloads } = svc;
  const { status = 'none', progress = 0 } = downloads.getStatus(track.id) || {};
  const run = (action) => () => { action(); closeTop(); };
  const isLocal = track.source === 'local';

  let download;
  if (status === 'queued' || status === 'downloading') {
    download = menuItem('close', 'Cancelar descarga', run(() => downloads.cancel(track.id)), {
      testid: 'menu-download-cancel', note: status === 'queued' ? 'En espera' : progress ? `${Math.round(progress * 100)} %` : 'Conectando con la fuente…',
    });
  } else if (status === 'done') {
    download = [
      menuItem('save', 'Guardar en el equipo', run(() => saveToDevice(track)), { testid: 'menu-export', note: 'Copia el archivo a tu carpeta de descargas' }),
      menuItem('trash', isLocal ? 'Borrar archivo' : 'Borrar descarga', run(() => removeDownload(track)), { testid: 'menu-download-remove' }),
    ];
  } else if (track.downloadable && !isLocal && track.source !== 'youtube') {
    download = menuItem('download', status === 'error' ? 'Reintentar descarga' : 'Descargar', run(() => downloadTracks(track)), { testid: 'menu-download' });
  } else {
    download = menuItem('download', 'Descargar', null, { disabled: true, testid: 'menu-download', note: downloadReason(track) });
  }

  const link = safeHttps(track.permalink);
  openSheet({
    title: track.title,
    testid: 'track-sheet',
    anchor,
    header: h('div.sheet-track', null, artwork(track),
      h('div.sheet-track-text', null,
        h('h2.sheet-title', { text: track.title || 'Sin título' }),
        h('p', { text: track.artist || 'Artista desconocido' }),
        h('p.sheet-tags', null, qualityTag(track), h('span', { text: sourceName(track.source) })))),
    body: h('div.menu', null,
      menuItem('playNext', 'Reproducir a continuación', run(() => { player.playNext(track); toast('Suena después de este tema.'); }), { testid: 'menu-play-next' }),
      menuItem('queue', 'Agregar a la cola', run(() => { player.addToQueue(track); toast('Agregado a la cola.'); }), { testid: 'menu-queue' }),
      menuItem('listAdd', 'Agregar a una lista', () => pickPlaylist([track], { anchor }), { testid: 'menu-add-to-playlist' }),
      menuItem(library.isLiked(track.id) ? 'heartFull' : 'heart', library.isLiked(track.id) ? 'Quitar de Me gusta' : 'Me gusta',
        run(() => toggleLike(track)), { testid: 'menu-like' }),
      download,
      extras.map(({ iconName, text, action, testid, danger }) => menuItem(iconName, text, run(action), { testid, danger })),
      link ? h('a.menu-item', { href: link, target: '_blank', rel: 'noopener noreferrer', testid: 'menu-source', onclick: () => closeTop() },
        icon('external'), h('span.menu-text', null, `Ver en ${sourceName(track.source)}`,
          track.license ? h('span.menu-note', { text: `Licencia: ${track.license}` }) : null)) : null),
  });
}

export async function saveToDevice(track) {
  try {
    await svc.downloads.saveToDevice(track.id);
  } catch (error) {
    if (error?.name === 'AbortError') return; // se cerró el menú de compartir
    toast(errorText(error, 'No se pudo guardar el archivo.'), { kind: 'error' });
  }
}

export async function removeDownload(track) {
  try {
    await svc.downloads.remove(track.id);
    pendingDownloads.delete(track.id);
    toast(track.source === 'local' ? 'Archivo borrado de SpotyFree.' : 'Descarga borrada.');
  } catch (error) {
    toast(errorText(error), { kind: 'error' });
  }
}

/* ---------- Reordenar arrastrando ---------- */

/** Dibuja de nuevo una lista ordenable sin que quien usa el teclado pierda el lugar. */
export function keepHandleFocus(list, draw) {
  const active = document.activeElement;
  const id = active?.matches('.row-handle') && list().contains(active) ? active.closest('.row').dataset.trackId : null;
  draw();
  if (id) [...list().children].find((row) => row.dataset.trackId === id)?.querySelector('.row-handle')?.focus({ preventScroll: true });
}

/** Mueve filas con el dedo, el mouse o las flechas del teclado. onMove(desde, hasta) recibe posiciones. */
export function makeSortable(list, onMove) {
  list.addEventListener('keydown', (event) => {
    const handle = event.target.closest('.row-handle');
    if (!handle || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const rows = [...list.children];
    const from = rows.indexOf(handle.closest('.row'));
    const to = from + (event.key === 'ArrowUp' ? -1 : 1);
    if (to >= 0 && to < rows.length) onMove(from, to);
  });

  list.addEventListener('pointerdown', (event) => {
    const handle = event.target.closest('.row-handle');
    if (!handle || event.button) return;
    event.preventDefault();
    const row = handle.closest('.row');
    const rows = [...list.children];
    const from = rows.indexOf(row);
    const height = row.getBoundingClientRect().height;
    const scroller = list.closest('.scroll') || document.scrollingElement;
    const startY = event.clientY + scroller.scrollTop;
    let pointerY = event.clientY;
    let to = from;
    let frame = 0;
    handle.setPointerCapture(event.pointerId);
    row.classList.add('is-dragging');
    list.classList.add('is-sorting');

    const update = () => {
      const delta = pointerY + scroller.scrollTop - startY;
      to = Math.max(0, Math.min(rows.length - 1, from + Math.round(delta / height)));
      rows.forEach((other, index) => {
        if (other === row) other.style.transform = `translateY(${delta}px)`;
        else if (index > from && index <= to) other.style.transform = `translateY(${-height}px)`;
        else if (index < from && index >= to) other.style.transform = `translateY(${height}px)`;
        else other.style.transform = '';
      });
    };
    // Cerca de los bordes, la lista se desplaza sola.
    const edge = 44;
    const area = scroller === document.scrollingElement
      ? { top: 0, bottom: Math.min(...['bar', 'nav'].map((id) => document.getElementById(id).getBoundingClientRect()).map((box) => (box.top > innerHeight / 2 ? box.top : innerHeight))) }
      : scroller.getBoundingClientRect();
    const autoScroll = () => {
      const depth = Math.max(pointerY - (area.bottom - edge), 0) - Math.max(area.top + edge - pointerY, 0);
      if (depth && pointerY !== event.clientY) scroller.scrollTop += Math.max(-1, Math.min(1, depth / edge)) * 9;
      update();
      frame = requestAnimationFrame(autoScroll);
    };
    const move = (e) => { pointerY = e.clientY; };
    const end = (e) => {
      cancelAnimationFrame(frame);
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      rows.forEach((other) => { other.style.transform = ''; });
      row.classList.remove('is-dragging');
      list.classList.remove('is-sorting');
      if (e.type === 'pointerup' && to !== from) onMove(from, to);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
    frame = requestAnimationFrame(autoScroll);
  });
}
