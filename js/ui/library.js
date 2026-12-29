// Biblioteca: listas, Me gusta, Descargas, Archivos propios e Historial.
import { h, icon, iconButton, plural, fmtBytes, errorText, perFrame, fill } from './dom.js';
import { svc } from './services.js';
import { navigate } from './router.js';
import { confirmDialog, toast } from './panels.js';
import { trackList, trackRow, emptyState, skeletonRows, createPlaylist, playFrom, pendingDownloads, progressRing, syncRows, saveToDevice, recentTracks } from './tracks.js';
import { playlistCover, playShuffled } from './collection.js';

const TABS = [
  ['', 'Listas', 'tab-playlists'],
  ['me-gusta', 'Me gusta', 'tab-likes'],
  ['descargas', 'Descargas', 'tab-downloads'],
  ['propios', 'Archivos propios', 'tab-local'],
  ['historial', 'Historial', 'tab-history'],
];
const AUDIO_TYPES = 'audio/*,.mp3,.flac,.m4a,.aac,.ogg,.oga,.opus,.wav';

export function libraryScreen(route) {
  const tab = route.args[0] || '';
  const view = { '': playlistsView, 'me-gusta': likesView, descargas: downloadsView, propios: localView, historial: historyView }[tab] || playlistsView;
  const content = h('div', null, skeletonRows(4));
  const el = h('div.screen.library', null,
    h('h1', { text: 'Biblioteca' }),
    h('nav.chips', { 'aria-label': 'Secciones de la biblioteca' }, TABS.map(([id, name, testid]) =>
      h('a.chip', { href: id ? `#/biblioteca/${id}` : '#/biblioteca', class: id === tab ? 'is-on' : '', 'aria-current': id === tab ? 'page' : null, testid }, name))),
    content);
  const stop = view(content);
  return {
    title: TABS.find(([id]) => id === tab)?.[1] || 'Biblioteca',
    el,
    onShow() {
      // En el teléfono la sección activa puede quedar fuera de la vista.
      const active = el.querySelector('.chip.is-on');
      const strip = active?.parentElement;
      if (strip) strip.scrollLeft = active.offsetLeft - strip.clientWidth / 2 + active.offsetWidth / 2;
    },
    destroy: stop,
  };
}

/** Vuelve a dibujar cuando cambia algo de la biblioteca. */
function live(target, matches, draw) {
  let run = 0;
  const refresh = async () => {
    const turn = ++run;
    try { await draw(() => turn === run); } catch (error) { console.error(error); toast(errorText(error), { kind: 'error' }); }
  };
  const listener = (event) => { if (matches(event.detail || {})) refresh(); };
  target.addEventListener('change', listener);
  refresh();
  return { refresh, stop: () => { run += 1; target.removeEventListener('change', listener); } };
}

function playlistsView(content) {
  const { library } = svc;
  const create = async () => {
    const playlist = await createPlaylist();
    if (playlist) navigate(`#/lista/${encodeURIComponent(playlist.id)}`);
  };
  return live(library, ({ what }) => what === 'playlists', async (fresh) => {
    const playlists = await library.getPlaylists();
    if (!fresh()) return;
    const button = h('button.btn.btn-primary', { testid: 'create-playlist', onclick: create }, icon('plus'), 'Nueva lista');
    if (!playlists.length) {
      fill(content, emptyState({
        iconName: 'library', title: 'Todavía no armaste ninguna lista', testid: 'playlists-empty',
        text: 'Creá una y sumale temas desde los tres puntos de cada canción.', actions: [button],
      }));
      return;
    }
    fill(content, h('div.actions', null, button),
      h('ul.grid', { testid: 'playlists' }, playlists.map((playlist) => h('li.card', null,
        h('a.card-link', { href: `#/lista/${encodeURIComponent(playlist.id)}`, testid: 'playlist-card' },
          playlistCover(playlist.tracks),
          h('span.card-title', { text: playlist.name }),
          h('span.card-sub', { text: plural(playlist.tracks.length, 'tema', 'temas') }))))));
  }).stop;
}

function playActions(tracks) {
  return [
    h('button.btn.btn-primary', { testid: 'play-all', onclick: () => svc.player.playTracks(tracks, 0) }, icon('play'), 'Reproducir'),
    h('button.btn', { testid: 'play-shuffled', onclick: () => playShuffled(tracks) }, icon('shuffle'), 'Aleatorio'),
  ];
}

function likesView(content) {
  const { library } = svc;
  return live(library, ({ what }) => what === 'likes', async (fresh) => {
    const tracks = await library.getLikes();
    if (!fresh()) return;
    fill(content, ...(tracks.length
      ? [h('div.actions', null, playActions(tracks)), trackList(tracks, { showSource: true })]
      : [emptyState({
        iconName: 'heart', title: 'Acá van a estar tus favoritos', testid: 'likes-empty',
        text: 'Tocá el corazón de un tema mientras suena, o Me gusta en sus tres puntos.',
        actions: [h('a.btn.btn-primary', { href: '#/buscar' }, 'Buscar música')],
      })]));
  }).stop;
}

function historyView(content) {
  const { library } = svc;
  return live(library, ({ what }) => what === 'history', async (fresh) => {
    const tracks = await recentTracks(100);
    if (!fresh()) return;
    fill(content, tracks.length ? trackList(tracks, { showSource: true }) : emptyState({
      iconName: 'history', title: 'Todavía no escuchaste nada', testid: 'history-empty',
      text: 'Lo que escuches queda anotado acá, solo en este equipo.',
      actions: [h('a.btn.btn-primary', { href: '#/' }, 'Ir a Inicio')],
    }));
  }).stop;
}

async function usageLine() {
  try {
    const { used, persisted } = await svc.downloads.getUsage();
    return h('div.usage', { testid: 'usage' },
      h('p', null, h('strong', { text: fmtBytes(used) }), ' usados'),
      persisted ? null : h('p.usage-note', { text: 'Si al equipo le falta espacio, el navegador podría borrar lo guardado. Con la aplicación instalada es menos probable.' }));
  } catch {
    return null;
  }
}

function iosInstallNote() {
  if (!svc.platform.isIOS || svc.platform.isStandalone) return null;
  return h('div.hint', null, icon('phone'), h('div', null,
    h('p', { text: 'En iPhone, instalá la aplicación antes de descargar: Safari borra lo guardado por las webs que no usás en 7 días.' }),
    h('p', null, h('a.link', { href: '#/ajustes/instalar' }, 'Cómo instalarla'))));
}

function downloadsView(content) {
  const { downloads } = svc;
  const pendingBox = h('div');
  let blank = null; // aviso de que no hay nada; sobra mientras algo se está bajando

  const pendingTitle = h('h2');
  const pendingList = h('ul.rows');
  const pendingRows = new Map(); // id -> { status, row, note, ring }

  function pendingRow({ track, status, error }) {
    const failed = status === 'error';
    const row = trackRow(track, {
      onPlay: () => playFrom([track], 0),
      note: failed ? `No se pudo descargar: ${error || 'error desconocido'}` : 'En espera',
    });
    row.querySelector('.row-more').replaceWith(failed
      ? h('button.btn.btn-small', { testid: 'download-retry', onclick: () => downloads.enqueue(track) }, 'Reintentar')
      : iconButton('close', `Cancelar la descarga de ${track.title}`, { testid: 'download-cancel', onclick: () => downloads.cancel(track.id) }));
    if (failed) row.querySelector('.row-more')?.remove();
    row.querySelector('.row-time').remove();
    const ring = progressRing(0);
    if (!failed) row.querySelector('.row-status').replaceWith(ring);
    return { status, row, ring, note: row.querySelector('.row-note') };
  }

  // El progreso llega varias veces por segundo: se actualiza cada fila en su lugar, porque si se la
  // vuelve a crear, un toque sobre Cancelar se puede perder.
  const drawPending = perFrame(() => {
    // getPending() incluye lo que quedó a medias antes de recargar.
    const items = downloads.getPending ? downloads.getPending()
      : [...pendingDownloads].map(([id, track]) => ({ id, track, ...downloads.getStatus(id) })).filter(({ status }) => status !== 'done' && status !== 'none');
    pendingBox.hidden = !items.length;
    if (blank) blank.hidden = items.length > 0;
    pendingTitle.textContent = `En curso (${items.length})`;
    const ids = new Set(items.map(({ id }) => id));
    for (const [id, { row }] of pendingRows) {
      if (!ids.has(id)) { row.remove(); pendingRows.delete(id); }
    }
    items.forEach((item, index) => {
      let entry = pendingRows.get(item.id);
      if (!entry || (entry.status === 'error') !== (item.status === 'error')) {
        entry?.row.remove();
        entry = pendingRow(item);
        pendingRows.set(item.id, entry);
      }
      entry.status = item.status;
      if (pendingList.children[index] !== entry.row) pendingList.insertBefore(entry.row, pendingList.children[index] || null);
      if (item.status === 'error') return;
      const percent = Math.round((item.progress || 0) * 100);
      entry.ring.style.setProperty('--ring', `${percent}%`);
      entry.note.textContent = item.status === 'queued' ? 'En espera' : percent ? `${percent} %` : 'Conectando con la fuente…';
    });
  });
  pendingBox.append(h('section.block', { testid: 'downloads-pending' }, h('div.block-head', null, pendingTitle), pendingList));

  const list = live(downloads, ({ status }) => status === 'done' || status === 'none', async (fresh) => {
    const items = (await downloads.getAll()).filter(({ track }) => track.source !== 'local');
    const usage = await usageLine();
    if (!fresh()) return;
    drawPending();
    blank = null;
    if (!items.length) {
      fill(content, [iosInstallNote(), pendingBox, blank = emptyState({
        iconName: 'download', title: 'No hay descargas todavía', testid: 'downloads-empty',
        text: 'Lo que descargues suena sin conexión y sin gastar datos. Tocá los tres puntos de un tema y elegí Descargar.',
        actions: [h('a.btn.btn-primary', { href: '#/buscar' }, 'Buscar música')],
      })]);
      return;
    }
    items.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
    const tracks = items.map(({ track }) => track);
    const formats = new Map(items.map(({ id, format }) => [id, format]));
    const exportAll = async () => {
      toast(`Guardando ${plural(tracks.length, 'archivo', 'archivos')}. Si el navegador pregunta, permití varias descargas.`);
      for (const track of tracks) await saveToDevice(track);
    };
    const removeAll = async () => {
      const sure = await confirmDialog({
        title: '¿Borrar todas las descargas?', action: 'Borrar todo',
        text: `Se borran ${plural(tracks.length, 'tema', 'temas')} de este equipo. Podés volver a descargarlos cuando quieras.`,
      });
      if (!sure) return;
      try {
        for (const track of tracks) await downloads.remove(track.id);
        toast('Descargas borradas.');
      } catch (error) { toast(errorText(error), { kind: 'error' }); }
    };
    fill(content, [iosInstallNote(), usage, pendingBox,
      h('div.actions', null, playActions(tracks),
        h('button.btn', { testid: 'export-all', onclick: exportAll }, icon('save'), 'Guardar en el equipo'),
        h('button.btn', { testid: 'delete-all', onclick: removeAll }, icon('trash'), 'Borrar todo')),
      trackList(tracks, { formats, testid: 'downloads-list' })].filter(Boolean));
  });
  const onAny = () => drawPending();
  downloads.addEventListener('change', onAny);
  return () => { list.stop(); downloads.removeEventListener('change', onAny); };
}

function localView(content) {
  const { downloads } = svc;
  const progress = h('p.loading-text', { role: 'status', hidden: true });
  const input = h('input', { type: 'file', accept: AUDIO_TYPES, multiple: true, hidden: true, testid: 'import-input' });
  input.addEventListener('change', async () => {
    const files = [...input.files];
    input.value = '';
    if (!files.length) return;
    progress.hidden = false;
    progress.textContent = `Importando ${plural(files.length, 'archivo', 'archivos')}…`;
    const failed = [];
    try {
      const tracks = await downloads.importFiles(files, {
        onProgress: ({ done, total, name, error } = {}) => {
          if (done) progress.textContent = `Importando ${done} de ${total}…`;
          if (error) failed.push(`${name}: ${error}`);
        },
      });
      if (tracks.length) toast(`${plural(tracks.length, 'archivo importado', 'archivos importados')}.`);
      if (failed.length) toast(`No se ${failed.length === 1 ? 'pudo importar 1 archivo' : `pudieron importar ${failed.length} archivos`}. ${failed[0]}`, { kind: 'error' });
    } catch (error) {
      toast(errorText(error, 'No se pudieron importar los archivos.'), { kind: 'error' });
    }
    progress.hidden = true;
    list.refresh();
  });
  const button = (main) => h('button.btn', { class: main ? 'btn-primary' : '', testid: 'import-files', onclick: () => input.click() }, icon('plus'), 'Importar archivos');

  const list = live(downloads, ({ status }) => status === 'done' || status === 'none', async (fresh) => {
    const items = (await downloads.getAll()).filter(({ track }) => track.source === 'local');
    if (!fresh()) return;
    items.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
    const tracks = items.map(({ track }) => track);
    if (!tracks.length) {
      fill(content, input, progress, emptyState({
        iconName: 'note', title: 'Sumá tu propia música', testid: 'local-empty',
        text: 'Elegí archivos MP3, FLAC, M4A, OGG o WAV. Se copian a SpotyFree y suenan sin conexión.', actions: [button(true)],
      }));
      return;
    }
    fill(content, input, progress, h('div.actions', null, playActions(tracks), button(false)),
      trackList(tracks, { formats: new Map(items.map(({ id, format }) => [id, format])), testid: 'local-list' }));
    syncRows(content);
  });
  return list.stop;
}
