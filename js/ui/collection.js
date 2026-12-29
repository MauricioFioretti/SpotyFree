// Páginas con carátula grande: lista propia, disco y género.
import { h, icon, iconButton, plural, fmtTotal, errorText, safeHttps, fill } from './dom.js';
import { svc, sourceName } from './services.js';
import { navigate, goBack } from './router.js';
import { openSheet, menuItem, closeTop, confirmDialog, promptDialog, toast } from './panels.js';
import { artwork, setArtwork, tag, trackList, albumCard, emptyState, skeletonRows, downloadTracks, pickPlaylist, makeSortable, keepHandleFocus } from './tracks.js';
import { shelf } from './home.js';

const total = (tracks) => tracks.reduce((sum, track) => sum + (track.duration || 0), 0);

function topBar(fallback, menu) {
  return h('div.page-bar', null, iconButton('left', 'Volver', { testid: 'back', onclick: () => goBack(fallback) }), menu || null);
}

function playButtons(getTracks) {
  return [
    h('button.btn.btn-primary', { testid: 'play-all', onclick: () => { const tracks = getTracks(); if (tracks.length) svc.player.playTracks(tracks, 0); } }, icon('play'), 'Reproducir'),
    h('button.btn', { testid: 'play-shuffled', onclick: () => playShuffled(getTracks()) }, icon('shuffle'), 'Aleatorio'),
  ];
}

export function playShuffled(tracks) {
  if (!tracks.length) return;
  if (!svc.player.shuffle) svc.player.toggleShuffle();
  svc.player.playTracks(tracks, Math.floor(Math.random() * tracks.length));
}

/** Carátula de una lista: hasta cuatro tapas de sus temas. */
export function playlistCover(tracks) {
  const covers = [];
  for (const track of tracks) {
    if (covers.length === 4) break;
    if ((track.artwork || track.source === 'local') && !covers.some((other) => other.artwork === track.artwork)) covers.push(track);
  }
  if (covers.length < 4) return artwork(covers[0] || null);
  return h('div.art.art-grid', { 'aria-hidden': 'true' }, covers.map((track) => artwork(track)));
}

/* ---------- Lista propia ---------- */

export function playlistScreen(route) {
  const id = route.args[0];
  const { library } = svc;
  const content = h('div');
  const el = h('div.screen.collection', null, content);
  let playlist = null;

  async function load() {
    try {
      playlist = await library.getPlaylist(id);
    } catch (error) {
      fill(content, topBar('#/biblioteca'), emptyState({ iconName: 'alert', title: 'No se pudo abrir la lista', text: errorText(error) }));
      return;
    }
    if (playlist) render();
    else fill(content, topBar('#/biblioteca'), emptyState({
      iconName: 'library', title: 'Esta lista ya no existe', text: 'Puede que la hayas borrado.',
      actions: [h('a.btn.btn-primary', { href: '#/biblioteca' }, 'Ir a Biblioteca')],
    }));
  }

  async function attempt(action) {
    try { await action(); } catch (error) { toast(errorText(error), { kind: 'error' }); }
  }

  const move = (from, to) => attempt(async () => {
    // Se muestra enseguida; si guardar falla, load() vuelve al orden real.
    const [track] = playlist.tracks.splice(from, 1);
    playlist.tracks.splice(to, 0, track);
    render();
    try { await library.moveInPlaylist(id, from, to); } catch (error) { await load(); throw error; }
  });

  async function rename() {
    const name = await promptDialog({ title: 'Cambiar nombre', label: 'Nombre de la lista', value: playlist.name });
    if (name && name !== playlist.name) attempt(() => library.renamePlaylist(id, name));
  }

  async function remove() {
    const sure = await confirmDialog({
      title: '¿Borrar esta lista?', action: 'Borrar lista',
      text: `Se borra ${playlist.name} con sus ${plural(playlist.tracks.length, 'tema', 'temas')}. Lo que descargaste no se borra.`,
    });
    if (!sure) return;
    attempt(async () => {
      await library.deletePlaylist(id);
      toast('Lista borrada.');
      navigate('#/biblioteca', { replace: true });
    });
  }

  function openMenu(event) {
    const run = (action) => () => { action(); };
    openSheet({
      title: playlist.name, testid: 'playlist-menu', anchor: event.currentTarget,
      body: h('div.menu', null,
        menuItem('queue', 'Agregar a la cola', () => { svc.player.addToQueue(playlist.tracks); closeTop(); toast('Agregada a la cola.'); }, { testid: 'playlist-queue' }),
        menuItem('edit', 'Cambiar nombre', run(rename), { testid: 'playlist-rename' }),
        menuItem('trash', 'Borrar lista', run(remove), { testid: 'playlist-delete', danger: true })),
    });
  }

  const render = () => keepHandleFocus(() => content.querySelector('.rows') || content, draw);

  function draw() {
    const { tracks } = playlist;
    const extras = (track, index) => [
      index > 0 ? { iconName: 'up', text: 'Subir', action: () => move(index, index - 1), testid: 'menu-move-up' } : null,
      index < tracks.length - 1 ? { iconName: 'downArrow', text: 'Bajar', action: () => move(index, index + 1), testid: 'menu-move-down' } : null,
      { iconName: 'trash', text: 'Quitar de esta lista', testid: 'menu-remove-from-playlist', action: () => attempt(async () => {
        await library.removeFromPlaylist(id, track.id);
        toast('Quitado de la lista.');
      }) },
    ].filter(Boolean);
    const list = trackList(tracks, { extras, handle: tracks.length > 1, testid: 'playlist-tracks' });
    makeSortable(list, move);
    fill(content,
      topBar('#/biblioteca', iconButton('more', 'Opciones de la lista', { testid: 'playlist-more', onclick: openMenu })),
      h('header.hero', null, playlistCover(tracks),
        h('div.hero-text', null,
          h('h1', { text: playlist.name, testid: 'playlist-title' }),
          h('p.hero-sub', { text: [plural(tracks.length, 'tema', 'temas'), fmtTotal(total(tracks))].filter(Boolean).join(' · ') }),
          tracks.length ? h('div.actions', null, playButtons(() => playlist.tracks),
            h('button.btn', { testid: 'download-all', onclick: () => downloadTracks(playlist.tracks) }, icon('download'), 'Descargar todo')) : null)),
      tracks.length ? list : emptyState({
        iconName: 'listAdd', title: 'La lista está vacía', testid: 'playlist-empty',
        text: 'Buscá un tema, tocá sus tres puntos y elegí Agregar a una lista.',
        actions: [h('a.btn.btn-primary', { href: '#/buscar' }, 'Buscar música')],
      }));
  }

  const onChange = (event) => { if (event.detail?.what === 'playlists') load(); };
  library.addEventListener('change', onChange);
  content.append(topBar('#/biblioteca'), skeletonRows());
  load();
  return { title: 'Lista', el, destroy: () => library.removeEventListener('change', onChange) };
}

/* ---------- Disco ---------- */

export function albumScreen(route) {
  const id = route.args.join('/');
  const content = h('div');
  const el = h('div.screen.collection', null, content);
  const controller = new AbortController();

  async function load() {
    fill(content, topBar('#/'), h('div.hero', null, h('span.bone.bone-hero')), skeletonRows());
    try {
      const { album, tracks } = await svc.sources.getAlbum(id, { signal: controller.signal });
      if (!controller.signal.aborted) render(album, tracks || []);
    } catch (error) {
      if (controller.signal.aborted) return;
      fill(content, topBar('#/'), emptyState({
        iconName: 'alert', testid: 'album-error', title: navigator.onLine ? 'No se pudo abrir el disco' : 'Estás sin conexión',
        text: navigator.onLine ? errorText(error) : 'Para abrir este disco hace falta conexión.',
        actions: [h('button.btn.btn-primary', { onclick: load }, 'Reintentar')],
      }));
    }
  }

  function render(album, tracks) {
    const labels = new Set();
    tracks.forEach((track) => { if (track.formats?.[0]?.label) labels.add(track.formats[0].label); });
    const lossless = tracks.length > 0 && tracks.every((track) => track.formats?.[0]?.lossless);
    const link = safeHttps(album.permalink);
    const canDownload = tracks.some((track) => track.downloadable);
    const cover = artwork({ ...album, year: album.year || '' });
    if (!album.artwork && tracks[0]?.artwork) setArtwork(cover, tracks[0]);
    fill(content,
      topBar('#/', link ? h('a.icon-btn', { href: link, target: '_blank', rel: 'noopener noreferrer', 'aria-label': `Ver en ${sourceName(album.source)}`, title: `Ver en ${sourceName(album.source)}` }, icon('external')) : null),
      h('header.hero', null, cover,
        h('div.hero-text', null,
          h('h1', { text: album.title || 'Sin título', testid: 'album-title' }),
          h('p.hero-artist', { text: album.artist || 'Artista desconocido' }),
          h('p.hero-sub', null,
            labels.size === 1 ? tag([...labels][0], { lit: lossless }) : null,
            h('span', { text: [album.year, plural(tracks.length, 'tema', 'temas'), fmtTotal(total(tracks)), sourceName(album.source)].filter(Boolean).join(' · ') })),
          tracks.length ? h('div.actions', null, playButtons(() => tracks),
            canDownload ? h('button.btn', { testid: 'download-all', onclick: () => downloadTracks(tracks) }, icon('download'), 'Descargar todo') : null,
            h('button.btn', { testid: 'save-album', onclick: (event) => pickPlaylist(tracks, { anchor: event.currentTarget, suggested: album.title }) }, icon('listAdd'), 'A una lista')) : null)),
      tracks.length ? trackList(tracks, { numbered: true, mainArtist: album.artist }) : emptyState({ iconName: 'disc', title: 'Este disco no tiene temas para escuchar', text: 'Puede que la fuente los haya quitado.' }),
      album.license ? h('p.license', { text: `Licencia: ${album.license}` }) : null);
  }

  load();
  return { title: 'Disco', el, destroy: () => controller.abort() };
}

/* ---------- Género ---------- */

export function genreScreen(route) {
  const id = route.args[0];
  const name = svc.sources.GENRES.find((genre) => genre.id === id)?.name || id;
  const content = h('div');
  const controller = new AbortController();
  const el = h('div.screen', null, topBar('#/'), h('h1', { text: name, testid: 'genre-title' }), content);

  async function load() {
    fill(content, skeletonRows());
    try {
      const { tracks = [], albums = [] } = await svc.sources.browseGenre(id, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!tracks.length && !albums.length) throw new Error('No llegó música de este género. Reintentá en un rato.');
      fill(content,
        tracks.length ? h('div.actions', null, playButtons(() => tracks)) : '',
        albums.length ? h('section.block', null, h('div.block-head', null, h('h2', { text: 'Discos' })), shelf(albums, albumCard)) : '',
        tracks.length ? h('section.block', null, h('div.block-head', null, h('h2', { text: 'Temas' })), trackList(tracks)) : '');
    } catch (error) {
      if (controller.signal.aborted) return;
      fill(content, emptyState({
        iconName: 'alert', title: navigator.onLine ? `No se pudo abrir ${name}` : 'Estás sin conexión',
        text: navigator.onLine ? errorText(error) : 'Para explorar géneros hace falta conexión.',
        actions: [h('button.btn.btn-primary', { onclick: load }, 'Reintentar')],
      }));
    }
  }
  load();
  return { title: name, el, destroy: () => controller.abort() };
}
