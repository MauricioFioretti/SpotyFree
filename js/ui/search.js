// Buscar: cada fuente muestra sus resultados apenas responde. Pegar un enlace lo importa.
import { h, icon, iconButton, debounce, plural, errorText, fill } from './dom.js';
import { svc, sourceName } from './services.js';
import { replaceHash } from './router.js';
import { trackList, albumCard, emptyState, skeletonRows, createPlaylist, YOUTUBE_NOTE } from './tracks.js';
import { shelf } from './home.js';
import { navigate } from './router.js';

const LINK = /^\s*(https?:\/\/|www\.)?((www|m|music)\.)?(youtube\.com|youtu\.be|youtube-nocookie\.com|audius\.co|archive\.org)\/\S+/i;

export function searchScreen() {
  const { sources, settings } = svc;
  const input = h('input.field.search-field', {
    type: 'search', placeholder: 'Tema, artista, género o enlace', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    enterkeyhint: 'search', 'aria-label': 'Buscar música', testid: 'search-input',
  });
  const clearButton = iconButton('close', 'Borrar búsqueda', { class: 'search-clear', testid: 'search-clear', hidden: true, onclick: () => { input.value = ''; start(''); input.focus(); } });
  const filters = h('div.chips', { role: 'group', 'aria-label': 'Filtrar resultados', testid: 'search-filters', hidden: true });
  const output = h('div.results', { testid: 'search-results' });
  const status = h('p.sr', { role: 'status' });
  const el = h('div.screen.search', null,
    h('div.search-head', null,
      h('h1', { text: 'Buscar' }),
      h('form.search-form', { role: 'search', onsubmit: (event) => { event.preventDefault(); input.blur(); start(input.value); } },
        icon('search'), input, clearButton),
      filters, status),
    output);

  let controller = null;
  let query = null;
  let groups = new Map(); // fuente -> { source, tracks, albums, error } | null mientras busca
  let sourceFilter = 'all';
  let kind = 'all';
  const drawn = new Map(); // fuente -> { group, kind, el }: lo ya dibujado no se rehace cuando responde otra fuente

  const enabledSources = () => {
    const enabled = settings.getSetting('sources') || {};
    return sources.SOURCES.map((source) => source.id).filter((id) => id !== 'local' && enabled[id] !== false);
  };
  const missingKey = (id) => (id === 'youtube' && !settings.getSetting('youtubeApiKey')) || (id === 'jamendo' && !settings.getSetting('jamendoClientId'));

  function youtubeHint() {
    const ready = !missingKey('youtube') && enabledSources().includes('youtube');
    return h('div.hint', { testid: 'youtube-hint' },
      icon('video'),
      h('div', null,
        h('p', { text: 'Los artistas comerciales no suelen estar en las fuentes libres.' }),
        ready
          ? h('p', { text: 'Fijate en los resultados de YouTube: suenan en su reproductor oficial.' })
          : h('p', null, h('a.link', { href: '#/ajustes/youtube', testid: 'enable-youtube' }, 'Activá la búsqueda de YouTube en Ajustes'),
            ' o pegá acá el enlace de un video.')));
  }

  function showStart() {
    filters.hidden = true;
    fill(output,
      sources.GENRES.length ? h('section.block', null, h('div.block-head', null, h('h2', { text: 'Géneros' })),
        h('ul.genres', null, sources.GENRES.map((genre) => h('li', null,
          h('a.genre', { href: `#/genero/${encodeURIComponent(genre.id)}`, testid: 'genre', text: genre.name }))))) : null,
      youtubeHint());
  }

  function renderFilters() {
    const chip = (text, active, onclick, testid, count) => h('button.chip', { 'aria-pressed': String(active), class: active ? 'is-on' : '', onclick, testid },
      text, count === undefined ? null : h('span.chip-count', { text: count }));
    const ids = [...groups.keys()];
    filters.hidden = false;
    fill(filters,
      chip('Todo', kind === 'all' && sourceFilter === 'all', () => { kind = 'all'; sourceFilter = 'all'; render(); }, 'filter-all'),
      chip('Temas', kind === 'tracks', () => { kind = kind === 'tracks' ? 'all' : 'tracks'; render(); }, 'filter-tracks'),
      chip('Discos', kind === 'albums', () => { kind = kind === 'albums' ? 'all' : 'albums'; render(); }, 'filter-albums'),
      h('span.chip-gap'),
      ids.map((id) => {
        const group = groups.get(id);
        const count = group ? (group.error ? '!' : group.tracks.length + group.albums.length) : '…';
        return chip(sourceName(id), sourceFilter === id, () => { sourceFilter = sourceFilter === id ? 'all' : id; render(); }, `filter-${id}`, count);
      }));
  }

  function renderGroup(id, group) {
    const last = drawn.get(id);
    if (last && last.group === group && last.kind === kind) return last.el;
    const el = buildGroup(id, group);
    drawn.set(id, { group, kind, el });
    return el;
  }

  function buildGroup(id, group) {
    const head = h('div.group-head', null, h('h2', { text: sourceName(id) }));
    const box = h('section.block.group', { testid: `group-${id}` }, head);
    if (id === 'youtube') head.append(h('p.block-sub', { text: `Suena en el reproductor oficial. ${YOUTUBE_NOTE}` }));
    if (!group) {
      box.append(skeletonRows(3));
      return box;
    }
    if (group.error) {
      box.append(h('div.group-error', { role: 'alert', testid: 'source-error' }, icon('alert'),
        h('p', { text: group.error }),
        missingKey(id)
          ? h('a.btn.btn-small', { href: `#/ajustes/${id}` }, 'Configurar')
          : h('button.btn.btn-small', { onclick: () => start(query, true) }, 'Reintentar')));
    }
    const { tracks, albums } = group;
    const showAlbums = kind !== 'tracks' && albums.length;
    const showTracks = kind !== 'albums' && tracks.length;
    if (showAlbums) box.append(shelf(albums, albumCard));
    if (showTracks) box.append(trackList(tracks));
    if (!showAlbums && !showTracks && !group.error) box.append(h('p.group-empty', { text: 'Sin resultados.' }));
    return box;
  }

  function render() {
    renderFilters();
    const entries = [...groups].filter(([id]) => sourceFilter === 'all' || sourceFilter === id);
    // Primero lo que ya respondió con música; al final, lo vacío y los errores.
    const weight = ([, group]) => (!group ? 1 : group.tracks.length + group.albums.length ? 0 : 2);
    if (sourceFilter === 'all') entries.sort((a, b) => weight(a) - weight(b));
    const all = [...groups.values()];
    const total = all.reduce((sum, group) => sum + (group ? group.tracks.length + group.albums.length : 0), 0);
    const done = all.every(Boolean);
    status.textContent = done ? plural(total, 'resultado', 'resultados') : 'Buscando…';
    output.replaceChildren();
    if (done && !total) {
      const failed = all.some((group) => group.error);
      output.append(emptyState({
        iconName: 'search', testid: 'search-empty',
        title: navigator.onLine ? `Nada para “${query}”` : 'Estás sin conexión',
        text: !navigator.onLine ? 'Para buscar hace falta conexión. Lo descargado está en tu Biblioteca.'
          : failed ? 'Algunas fuentes no respondieron. Podés reintentar.' : 'Probá con menos palabras, o con el nombre del género.',
        actions: [
          h('button.btn', { onclick: () => start(query, true) }, 'Reintentar'),
          navigator.onLine ? null : h('a.btn.btn-primary', { href: '#/biblioteca/descargas' }, 'Ir a Descargas'),
        ].filter(Boolean),
      }));
    }
    output.append(...entries.filter(([, group]) => !(done && !total) || (group.error && navigator.onLine)).map(([id, group]) => renderGroup(id, group)));
    if (done) output.append(youtubeHint());
  }

  async function runImport(url) {
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    filters.hidden = true;
    fill(output, h('p.loading-text', { role: 'status', text: 'Abriendo el enlace…' }), skeletonRows(3));
    try {
      const { title, tracks } = await sources.importFromUrl(url.trim(), { signal });
      if (signal.aborted) return;
      fill(output, h('section.block', { testid: 'import-result' },
        h('div.block-head', null, h('div', null,
          h('h2', { text: title || 'Del enlace' }), h('p.block-sub', { text: plural(tracks.length, 'tema', 'temas') }))),
        h('div.actions', null,
          h('button.btn.btn-primary', { testid: 'import-play', onclick: () => svc.player.playTracks(tracks, 0) }, icon('play'), 'Reproducir'),
          h('button.btn', { testid: 'import-save', onclick: async () => {
            const playlist = await createPlaylist(tracks, title);
            if (playlist) navigate(`#/lista/${encodeURIComponent(playlist.id)}`);
          } }, icon('listAdd'), 'Guardar como lista')),
        trackList(tracks)));
    } catch (error) {
      if (signal.aborted) return;
      fill(output, emptyState({
        iconName: 'link', testid: 'import-error', title: 'No se pudo abrir el enlace', text: errorText(error),
        actions: [h('button.btn', { onclick: () => runImport(url) }, 'Reintentar')],
      }));
    }
  }

  async function runSearch(text) {
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    drawn.clear();
    groups = new Map(enabledSources().filter((id) => !missingKey(id)).map((id) => [id, null]));
    if (!groups.size && sources.SOURCES.length) {
      filters.hidden = true;
      fill(output, emptyState({
        iconName: 'settings', title: 'No hay fuentes activadas', text: 'Activá al menos una para buscar música.',
        actions: [h('a.btn.btn-primary', { href: '#/ajustes/fuentes' }, 'Ver fuentes')],
      }));
      return;
    }
    if (sourceFilter !== 'all' && !groups.has(sourceFilter)) sourceFilter = 'all';
    render();
    const receive = (result) => {
      if (signal.aborted || !result) return;
      const clean = { tracks: result.tracks || [], albums: result.albums || [], error: result.error || null, source: result.source };
      // Sin clave cargada no es una falla: ya lo explica el aviso de abajo.
      if (missingKey(clean.source) && !clean.tracks.length && !clean.albums.length) { groups.delete(clean.source); return; }
      groups.set(clean.source, clean);
    };
    try {
      const results = await sources.search(text, { limit: 20, signal, onResult: (result) => { receive(result); if (!signal.aborted) render(); } });
      if (signal.aborted) return;
      (results || []).filter((result) => !groups.get(result.source)).forEach(receive);
      for (const [id, group] of groups) if (!group) groups.set(id, { source: id, tracks: [], albums: [], error: null });
      render();
    } catch (error) {
      if (signal.aborted) return;
      for (const [id, group] of groups) if (!group) groups.set(id, { source: id, tracks: [], albums: [], error: errorText(error) });
      render();
    }
  }

  function start(text, force = false) {
    later.cancel();
    const clean = text.trim();
    clearButton.hidden = !text;
    if (clean === query && !force) return;
    query = clean;
    replaceHash(clean ? `#/buscar?q=${encodeURIComponent(clean)}` : '#/buscar');
    if (!clean) { controller?.abort(); showStart(); }
    else if (LINK.test(clean)) runImport(/^https?:/i.test(clean) ? clean : `https://${clean}`);
    else runSearch(clean);
  }
  const later = debounce((text) => start(text), 450);

  input.addEventListener('input', () => {
    clearButton.hidden = !input.value;
    const text = input.value.trim();
    if (!text) start('');
    else if (LINK.test(text)) start(text);
    else if (text.length > 1) later(text);
  });
  const offSettings = settings.onSettingChange((key) => {
    if (!['sources', 'youtubeApiKey', 'jamendoClientId'].includes(key)) return;
    if (query) { const text = query; query = null; pendingRefresh = text; } else showStart();
  });
  let pendingRefresh = null;

  return {
    title: 'Buscar',
    el,
    onShow(route) {
      const text = pendingRefresh ?? route.query.get('q') ?? (query || '');
      pendingRefresh = null;
      if (input.value.trim() !== text) input.value = text;
      if (query === null || text !== query) start(text, true);
      else if (query) replaceHash(`#/buscar?q=${encodeURIComponent(query)}`);
      if (!text && matchMedia('(hover: hover)').matches) input.focus({ preventScroll: true });
    },
    destroy() { controller?.abort(); offSettings?.(); },
  };
}
