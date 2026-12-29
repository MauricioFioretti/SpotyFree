// Inicio: géneros en el dial, lo último que se escuchó y las secciones de cada fuente a medida que llegan.
import { h, emblem, errorText, fill } from './dom.js';
import { svc, failures } from './services.js';
import { trackList, trackCard, albumCard, section, emptyState, skeletonCards, skeletonRows, playFrom, syncRows, recentTracks } from './tracks.js';

const REFRESH = 30 * 60 * 1000;

/** Los géneros como emisoras de un sintonizador. */
export function tuner() {
  const { GENRES } = svc.sources;
  if (!GENRES.length) return null;
  return h('nav.tuner', { 'aria-label': 'Géneros', testid: 'tuner' },
    h('ul', null, GENRES.map((genre) => h('li', null,
      h('a.station', { href: `#/genero/${encodeURIComponent(genre.id)}`, testid: 'genre', text: genre.name })))));
}

export function shelf(items, render, className = '') {
  return h('ul.shelf', { class: className }, items.map((item, index) => render(item, index)));
}

export function homeScreen() {
  const recent = h('div');
  const feed = h('div.feed', { testid: 'home-sections' });
  const el = h('div.screen.home', null,
    h('header.home-head', null,
      h('h1.wordmark', null, emblem(), 'SpotyFree'),
      failures.length ? h('p.notice', { role: 'status', testid: 'module-failure' },
        `No se pudo cargar ${failures.map((failure) => failure.label).join(', ')}. El resto funciona. Recargá para reintentar.`) : null),
    tuner(), recent, feed);

  let controller = null;
  let loadedAt = 0;

  async function loadRecent() {
    let tracks = [];
    try { tracks = await recentTracks(12); } catch { /* sin historial no hay sección */ }
    recent.replaceChildren();
    if (tracks.length) {
      recent.append(section('Escuchado recientemente', '', shelf(tracks, (track, index) => trackCard(track, () => playFrom(tracks, index))),
        h('a.more-link', { href: '#/biblioteca/historial' }, 'Ver todo')));
      syncRows(recent);
    }
  }

  function render({ title, subtitle, kind, items }, hasCovers) {
    if (!items?.length) return null;
    if (kind === 'albums') return section(title, subtitle, shelf(items, albumCard));
    // La primera sección de temas va con carátulas grandes; las demás, en filas compactas.
    if (!hasCovers) return section(title, subtitle, shelf(items, (track, index) => trackCard(track, () => playFrom(items, index), { withQuality: true }), 'shelf-big'));
    return section(title, subtitle, trackList(items, { className: 'rows-shelf', showSource: false }));
  }

  async function loadFeed() {
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    const waiting = h('div', { testid: 'loading' }, h('div.bone.bone-head'), skeletonCards(), h('div.bone.bone-head'), skeletonRows(4));
    fill(feed, waiting);
    let shown = 0;
    let covers = false;
    const show = (item) => {
      if (signal.aborted) return;
      const block = render(item, covers);
      if (item.kind === 'tracks') covers = true;
      if (!block) return;
      shown += 1;
      waiting.before(block);
      if (shown === 1) fill(waiting, h('div.bone.bone-head'), skeletonCards());
      syncRows(block);
    };
    let message = '';
    try {
      const seen = new Set();
      const once = (item) => { if (!seen.has(item.id)) { seen.add(item.id); show(item); } };
      const sections = await svc.sources.home({ signal, onSection: once });
      (sections || []).forEach(once);
    } catch (error) {
      if (signal.aborted) return;
      message = errorText(error);
    }
    if (signal.aborted) return;
    waiting.remove();
    if (shown) { loadedAt = Date.now(); return; }
    const retry = h('button.btn.btn-primary', { onclick: loadFeed, testid: 'retry' }, 'Reintentar');
    if (!navigator.onLine) {
      feed.append(emptyState({
        iconName: 'alert', title: 'Estás sin conexión', testid: 'home-offline',
        text: 'Podés escuchar lo que ya descargaste. Cuando vuelva la conexión, reintentá.',
        actions: [h('a.btn.btn-primary', { href: '#/biblioteca/descargas' }, 'Ir a Descargas'), h('button.btn', { onclick: loadFeed }, 'Reintentar')],
      }));
    } else {
      feed.append(emptyState({
        iconName: 'alert', title: 'No llegó música de ninguna fuente', testid: 'home-error',
        text: message || 'Puede ser algo pasajero. Reintentá, o revisá en Ajustes que haya fuentes activadas.',
        actions: [retry, h('a.btn', { href: '#/ajustes/fuentes' }, 'Ver fuentes')],
      }));
    }
  }

  const offLibrary = () => svc.library.removeEventListener('change', onLibrary);
  function onLibrary(event) { if (event.detail?.what === 'history') loadRecent(); }
  svc.library.addEventListener('change', onLibrary);
  const onOnline = () => { if (!loadedAt) loadFeed(); };
  window.addEventListener('online', onOnline);

  loadRecent();
  loadFeed();
  return {
    title: 'Inicio',
    el,
    onShow() { if (loadedAt && Date.now() - loadedAt > REFRESH && navigator.onLine) loadFeed(); },
    destroy() { controller?.abort(); offLibrary(); window.removeEventListener('online', onOnline); },
  };
}
