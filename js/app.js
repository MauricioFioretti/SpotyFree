// Arranque: carga los módulos, dibuja la navegación y conecta teclado, conexión y actualizaciones.
import { h, icon, emblem, fill } from './ui/dom.js';
import { svc, loadServices } from './ui/services.js';
import { startRouter, onRoute, navigate } from './ui/router.js';
import { toast } from './ui/panels.js';
import { watchRows } from './ui/tracks.js';
import { initPlayerView } from './ui/player-view.js';
import { homeScreen } from './ui/home.js';
import { searchScreen } from './ui/search.js';
import { libraryScreen } from './ui/library.js';
import { playlistScreen, albumScreen, genreScreen } from './ui/collection.js';
import { settingsScreen } from './ui/settings.js';

const NAV = [
  ['inicio', '#/', 'home', 'Inicio', 'nav-home'],
  ['buscar', '#/buscar', 'search', 'Buscar', 'nav-search'],
  ['biblioteca', '#/biblioteca', 'library', 'Biblioteca', 'nav-library'],
  ['ajustes', '#/ajustes', 'settings', 'Ajustes', 'nav-settings'],
];
const OWNER = { lista: 'biblioteca' }; // pantallas que pertenecen a una pestaña

function drawNav() {
  const nav = document.getElementById('nav');
  nav.append(
    h('a.brand', { href: '#/', 'aria-label': 'SpotyFree, ir a Inicio' }, emblem(), h('span', { text: 'SpotyFree' })),
    h('ul', null, NAV.map(([name, href, iconName, label, testid]) => {
      const link = h('a.nav-link', { href, testid }, icon(iconName), h('span', { text: label }));
      link.dataset.name = name;
      return h('li', null, link);
    })),
    h('div.side-lists', { testid: 'side-lists' }));
  onRoute((route) => {
    const active = OWNER[route.name] || route.name;
    nav.querySelectorAll('.nav-link').forEach((link) => {
      if (link.dataset.name === active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    nav.querySelectorAll('.side-list').forEach((link) => {
      if (route.name === 'lista' && link.dataset.id === route.args[0]) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
  });
}

/** En pantallas anchas, las listas quedan a mano en la barra lateral. */
async function drawSideLists() {
  const box = document.querySelector('.side-lists');
  try {
    const playlists = await svc.library.getPlaylists();
    fill(box,
      h('p.side-title', { text: 'Tus listas' }),
      ...(playlists.length ? [h('ul', null, playlists.map((playlist) => {
        const link = h('a.side-list', { href: `#/lista/${encodeURIComponent(playlist.id)}`, text: playlist.name, title: playlist.name });
        link.dataset.id = playlist.id;
        return h('li', null, link);
      }))] : [h('p.side-empty', { text: 'Las que armes aparecen acá.' })]));
  } catch { box.replaceChildren(); }
}

function watchConnection() {
  const strip = document.getElementById('offline');
  const update = () => {
    strip.hidden = navigator.onLine;
    if (!navigator.onLine) {
      fill(strip, 'Sin conexión. ', h('a.link', { href: '#/biblioteca/descargas' }, 'Escuchá lo que descargaste'));
    }
  };
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  update();
}

function watchKeyboard() {
  const typing = (target) => target.closest?.('input:not([type=range]):not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable]');
  // Si se llegó con el teclado hasta un control, la tecla es de ese control.
  const usingControl = (target) => target.closest?.('a, button, summary, input, [role=slider]') && target.matches(':focus-visible');
  let swallowed = false;
  document.addEventListener('keydown', (event) => {
    const { target, key } = event;
    if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented || typing(target) || !svc.player.current) return;
    if (key === ' ') {
      if (usingControl(target)) return;
      event.preventDefault();
      swallowed = true;
      if (!event.repeat) svc.player.toggle();
    } else if (key === 'ArrowRight' || key === 'ArrowLeft') {
      if (target.closest?.('input, [role=slider], .chips, .shelf, .tuner') && usingControl(target)) return;
      event.preventDefault();
      const forward = key === 'ArrowRight';
      if (event.shiftKey) { if (forward) svc.player.next(); else svc.player.prev(); } else {
        const limit = svc.player.duration || Infinity;
        svc.player.seek(Math.max(0, Math.min(limit, svc.player.position + (forward ? 5 : -5))));
      }
    }
  });
  // Firefox dispara el clic del botón al soltar la barra: se corta también ahí.
  document.addEventListener('keyup', (event) => {
    if (event.key === ' ' && swallowed) { swallowed = false; event.preventDefault(); }
  });
}

function safely(name, run) {
  try { return run(); } catch (error) { console.error(`Falló ${name}`, error); return null; }
}

async function start() {
  await loadServices();
  document.documentElement.classList.toggle('is-ios', svc.platform.isIOS);
  safely('la navegación', drawNav);
  safely('el reproductor', () => svc.player.init({ youtubeContainer: document.getElementById('yt-player') }));
  safely('la vista del reproductor', initPlayerView);
  safely('las filas', watchRows);
  safely('la conexión', watchConnection);
  safely('el teclado', watchKeyboard);
  document.getElementById('boot')?.remove();
  startRouter({
    inicio: homeScreen,
    buscar: searchScreen,
    biblioteca: libraryScreen,
    lista: playlistScreen,
    disco: albumScreen,
    genero: genreScreen,
    ajustes: settingsScreen,
  }, document.getElementById('contenido'));

  drawSideLists();
  svc.library.addEventListener('change', (event) => { if (event.detail?.what === 'playlists') drawSideLists(); });
  safely('las actualizaciones', () => svc.pwa.registerServiceWorker({
    onUpdate: (apply) => toast('Hay una versión nueva de SpotyFree.', { sticky: true, action: 'Actualizar', onAction: apply }),
  }));
}

start().catch((error) => {
  console.error(error);
  toast('Algo falló al arrancar. Recargá la aplicación.', { kind: 'error', sticky: true, action: 'Recargar', onAction: () => location.reload() });
});

export { navigate };
