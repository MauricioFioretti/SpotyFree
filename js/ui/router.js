// Navegación con hash. Las pantallas visitadas quedan en memoria para que Atrás las muestre tal como estaban.
import { closeAll, syncPanels } from './panels.js';
import { h, icon, errorText, fill } from './dom.js';
import { syncRows } from './tracks.js';

const KEEP = new Set(['inicio', 'buscar']); // vuelven como estaban también desde la barra
const MAX_CACHED = 8;

let screens = {};
let outlet = null;
let current = null; // { key, hash, screen, y }
const cache = new Map();
const watchers = new Set();

export const onRoute = (callback) => { watchers.add(callback); };

function decode(part) {
  try { return decodeURIComponent(part); } catch { return part; }
}

export function parse(hash) {
  const raw = hash.replace(/^#?\/?/, '');
  const cut = raw.indexOf('?');
  const path = cut < 0 ? raw : raw.slice(0, cut);
  const parts = path.split('/').filter(Boolean).map(decode);
  return {
    name: parts[0] || 'inicio',
    args: parts.slice(1),
    query: new URLSearchParams(cut < 0 ? '' : raw.slice(cut + 1)),
    hash: `#/${raw}`,
  };
}

function keyOf(route) {
  if (route.name === 'buscar' || route.name === 'ajustes') return route.name;
  return [route.name, ...route.args].join('/');
}

function build(route) {
  const create = screens[route.name];
  if (!create) return { title: 'No encontrado', el: failed('Esa pantalla no existe.', route) };
  try {
    return create(route);
  } catch (error) {
    console.error(error);
    return { title: 'Error', el: failed(errorText(error), route) };
  }
}

function failed(text, route) {
  return h('div.screen', null, h('div.empty', null,
    icon('alert'),
    h('h1.empty-title', { text: 'No se pudo abrir esta pantalla' }),
    h('p', { text }),
    h('div.empty-actions', null,
      h('button.btn', { onclick: () => { current = null; cache.delete(keyOf(route)); render(false); } }, 'Reintentar'),
      h('a.btn.btn-primary', { href: '#/' }, 'Ir a Inicio'))));
}

function render(isBack) {
  const route = parse(location.hash);
  const key = keyOf(route);
  if (current && current.key === key) {
    current.hash = route.hash;
    current.screen.onShow?.(route);
    watchers.forEach((callback) => callback(route));
    return;
  }
  if (current) {
    current.y = window.scrollY;
    current.screen.el.remove();
  }
  const reuse = isBack || KEEP.has(route.name);
  let entry = cache.get(key);
  if (entry && !reuse) {
    entry.screen.destroy?.();
    cache.delete(key);
    entry = null;
  }
  if (!entry) entry = { key, y: 0, screen: build(route) };
  entry.hash = route.hash;
  cache.delete(key);
  cache.set(key, entry);
  for (const [oldKey, old] of cache) {
    if (cache.size <= MAX_CACHED) break;
    old.screen.destroy?.();
    cache.delete(oldKey);
  }
  current = entry;
  fill(outlet, entry.screen.el);
  syncRows(entry.screen.el);
  window.scrollTo(0, reuse ? entry.y : 0);
  entry.screen.onShow?.(route);
  watchers.forEach((callback) => callback(route));
  document.title = entry.screen.title ? `${entry.screen.title} · SpotyFree` : 'SpotyFree';
}

export async function navigate(hash, { replace = false } = {}) {
  await closeAll();
  const route = parse(hash);
  if (current && current.hash === route.hash && !replace) {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  if (replace) history.replaceState({ panels: 0 }, '', route.hash);
  else history.pushState({ panels: 0 }, '', route.hash);
  render(false);
  outlet.focus({ preventScroll: true });
}

/** Cambia la dirección sin volver a dibujar ni sumar una entrada (por ejemplo, al escribir en el buscador). */
export function replaceHash(hash) {
  const route = parse(hash);
  if (current) current.hash = route.hash;
  history.replaceState(history.state || { panels: 0 }, '', route.hash);
}

/** Atrás dentro de la aplicación; si se entró directo por un enlace, va a la pantalla indicada. */
export function goBack(fallback) {
  if (history.length > 1 && cache.size > 1) history.back();
  else navigate(fallback, { replace: true });
}

export function startRouter(definitions, element) {
  screens = definitions;
  outlet = element;
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  history.replaceState({ panels: 0 }, '');
  window.addEventListener('popstate', (event) => {
    syncPanels(event.state?.panels || 0);
    if (!current || parse(location.hash).hash !== current.hash) render(true);
  });
  window.addEventListener('hashchange', () => {
    if (!current || parse(location.hash).hash !== current.hash) render(true);
  });
  document.addEventListener('click', (event) => {
    const link = event.target.closest?.('a[href^="#/"]');
    if (!link || event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.button) return;
    event.preventDefault();
    navigate(link.getAttribute('href'));
  });
  render(false);
}
