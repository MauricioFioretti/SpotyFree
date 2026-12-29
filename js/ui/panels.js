// Paneles (reproductor completo, menús, diálogos) y avisos.
// Cada panel suma una entrada al historial: así el botón Atrás del teléfono lo cierra.
import { h, icon, iconButton } from './dom.js';

const stack = []; // { type: 'sheet' | 'now' | 'queue', modal, onClose }
const watchers = new Set();
let waiting = null;

const WIDE = window.matchMedia('(min-width: 1100px)');

export const hasSheet = () => stack.some((panel) => panel.type === 'sheet');
export const isOpen = (type) => stack.some((panel) => panel.type === type);
export const onPanelsChange = (callback) => { watchers.add(callback); };

function changed() {
  const app = document.getElementById('app');
  const now = document.getElementById('now');
  app.inert = stack.some((panel) => panel.modal);
  now.inert = hasSheet();
  document.documentElement.classList.toggle('has-panel', stack.some((panel) => panel.modal));
  document.documentElement.classList.toggle('has-sheet', hasSheet());
  watchers.forEach((callback) => callback());
}

export function openPanel(panel) {
  stack.push(panel);
  history.pushState({ panels: stack.length }, '');
  changed();
}

function back(count) {
  if (waiting) return waiting.promise;
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  const target = stack.length - count;
  waiting = { promise, resolve, timer: setTimeout(() => syncPanels(target), 600) };
  history.go(-count);
  return promise;
}

export const closeTop = () => (stack.length ? back(1) : Promise.resolve());
export const closeAll = () => (stack.length ? back(stack.length) : Promise.resolve());

/** Lo llama el navegador de pantallas en cada popstate: cierra lo que esté por encima de la profundidad indicada. */
export function syncPanels(depth) {
  const before = stack.length;
  while (stack.length > depth) stack.pop().onClose?.();
  if (waiting) {
    const { resolve, timer } = waiting;
    clearTimeout(timer);
    waiting = null;
    resolve();
  }
  if (before !== stack.length) changed();
}

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && stack.length) {
    event.preventDefault();
    closeTop();
  }
});

/** Hoja inferior en el teléfono; menú junto al botón o ventana centrada en pantallas anchas. */
export function openSheet({ title, header, body, testid, anchor, onClose, className = '' }) {
  // Los avisos breves no deben tapar las opciones que se acaban de abrir.
  document.querySelectorAll('.toast:not([data-sticky])').forEach((el) => el.remove());
  const top = stack[stack.length - 1];
  const reuse = top?.type === 'sheet' ? top : null;
  const opener = reuse ? reuse.opener : document.activeElement;

  const sheet = h('div.sheet', {
    role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1', testid, class: className,
  },
  h('div.sheet-head', null,
    header || h('h2.sheet-title', { text: title }),
    iconButton('close', 'Cerrar', { class: 'sheet-close', testid: 'sheet-close', onclick: closeTop })),
  h('div.sheet-body', null, body));
  const root = h('div.sheet-root', null, h('div.scrim', { onclick: closeTop }), sheet);

  const panel = {
    type: 'sheet',
    modal: true,
    opener,
    onClose() {
      root.remove();
      onClose?.();
      if (opener && opener.isConnected && !stack.some((item) => item.type === 'sheet')) {
        // El foco vuelve recién cuando el fondo deja de estar inerte.
        queueMicrotask(() => opener.focus?.({ preventScroll: true }));
      }
    },
  };

  if (reuse) {
    // Un menú que abre otro ocupa la misma entrada del historial.
    const opened = stack.indexOf(reuse);
    stack[opened] = panel;
    reuse.onClose();
    document.getElementById('layer').append(root);
    changed();
  } else {
    document.getElementById('layer').append(root);
    openPanel(panel);
  }

  if (anchor && WIDE.matches) placeNextTo(root, sheet, anchor);
  const first = sheet.querySelector('[data-autofocus]') || sheet;
  first.focus({ preventScroll: true });
  if (first.select) first.select();
  return sheet;
}

function placeNextTo(root, sheet, anchor) {
  root.classList.add('is-popover');
  const button = anchor.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = sheet;
  let left = Math.min(button.right - width, innerWidth - width - 8);
  let top = button.bottom + 4;
  if (top + height > innerHeight - 8) top = Math.max(8, button.top - height - 4);
  // Nada puede quedar encima del video de YouTube.
  const stage = document.getElementById('yt-stage');
  if (stage.classList.contains('is-active')) {
    const video = stage.getBoundingClientRect();
    const overlaps = left < video.right && left + width > video.left && top < video.bottom && top + height > video.top;
    if (overlaps) left = video.left - width - 8;
  }
  sheet.style.left = `${Math.max(8, left)}px`;
  sheet.style.top = `${top}px`;
}

export function menuItem(iconName, text, onclick, { testid, danger, disabled, note } = {}) {
  return h('button.menu-item', { testid, class: danger ? 'is-danger' : '', disabled, onclick },
    icon(iconName),
    h('span.menu-text', null, text, note ? h('span.menu-note', { text: note }) : null));
}

export function confirmDialog({ title, text, action, danger = true }) {
  return new Promise((resolve) => {
    let result = false;
    openSheet({
      title,
      testid: 'dialog',
      className: 'is-dialog',
      onClose: () => resolve(result),
      body: [
        h('p.dialog-text', { text }),
        h('div.dialog-actions', null,
          h('button.btn', { onclick: closeTop, testid: 'dialog-cancel', 'data-autofocus': true }, 'Cancelar'),
          h('button.btn', {
            class: danger ? 'btn-danger' : 'btn-primary', testid: 'dialog-confirm',
            onclick: () => { result = true; closeTop(); },
          }, action)),
      ],
    });
  });
}

export function promptDialog({ title, label, value = '', action = 'Guardar', placeholder = '' }) {
  return new Promise((resolve) => {
    let result = null;
    const input = h('input.field', {
      type: 'text', value, placeholder, maxlength: '100', autocomplete: 'off', 'data-autofocus': true, testid: 'dialog-input', 'aria-label': label,
    });
    const form = h('form', {
      onsubmit(event) {
        event.preventDefault();
        const text = input.value.trim();
        if (!text) { input.focus(); return; }
        result = text;
        closeTop();
      },
    },
    h('label.field-label', null, label, input),
    h('div.dialog-actions', null,
      h('button.btn', { onclick: closeTop, testid: 'dialog-cancel' }, 'Cancelar'),
      h('button.btn.btn-primary', { type: 'submit', testid: 'dialog-confirm' }, action)));
    openSheet({ title, testid: 'dialog', className: 'is-dialog', body: form, onClose: () => resolve(result) });
  });
}

/** Aviso breve. Con sticky queda hasta que se toque. */
export function toast(text, { kind = 'info', action, onAction, sticky = false } = {}) {
  const root = document.getElementById('toasts');
  for (const other of [...root.children]) {
    if (other.dataset.text === text) other.remove();
  }
  const close = () => { clearTimeout(timer); el.remove(); };
  const el = h('div.toast', { class: `is-${kind}`, role: kind === 'error' ? 'alert' : null, testid: 'toast' },
    h('span.toast-text', { text }),
    action ? h('button.toast-action', { onclick: () => { close(); onAction(); } }, action) : null,
    sticky ? iconButton('close', 'Cerrar aviso', { onclick: close }) : null);
  el.dataset.text = text;
  root.append(el);
  const normal = [...root.children].filter((child) => !child.dataset.sticky);
  if (normal.length > 2) normal[0].remove();
  if (sticky) el.dataset.sticky = '1';
  const timer = sticky ? 0 : setTimeout(() => el.remove(), kind === 'error' || action ? 7000 : 3500);
  return close;
}
