// Ayudas para construir la interfaz. Nada acá usa innerHTML: todo texto entra como texto.

const SVG_NS = 'http://www.w3.org/2000/svg';

/** h('button.btn', { type: 'button', onclick, testid }, 'Texto', nodo, [más nodos]) */
export function h(tag, props, ...children) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (classes.length) el.className = classes.join(' ');
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.classList.add(...String(value).split(/\s+/).filter(Boolean));
    else if (key === 'text') el.textContent = value;
    else if (key === 'testid') el.dataset.testid = value;
    else if (key === 'value') el.value = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  if (name === 'button' && !el.hasAttribute('type')) el.type = 'button';
  add(el, children);
  return el;
}

function add(el, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) add(el, child);
    else el.append(child); // append() convierte los textos en nodos de texto
  }
}

/** Reemplaza el contenido. A diferencia de replaceChildren(), acepta listas y saltea los vacíos en vez de escribir "null". */
export function fill(el, ...children) {
  el.replaceChildren();
  add(el, children);
}

// Cada icono: trazos (line) o figuras llenas (fill), en una grilla de 24.
const ICONS = {
  home: { line: ['M4 11.4 12 5l8 6.4V19a1 1 0 0 1-1 1h-4.6v-5.2H9.6V20H5a1 1 0 0 1-1-1z'] },
  search: { line: ['M10.8 4.6a6.2 6.2 0 1 1 0 12.4 6.2 6.2 0 0 1 0-12.4z', 'M15.4 15.4 20 20'] },
  library: { line: ['M5 4.5v15', 'M9.6 4.5v15', 'M14 5.2l4.6 14'] },
  settings: { line: ['M4.5 7h7.2', 'M17.3 7h2.2', 'M4.5 17h2.2', 'M12.3 17h7.2', 'M14.5 4.4a2.6 2.6 0 1 1 0 5.2 2.6 2.6 0 0 1 0-5.2z', 'M9.5 14.4a2.6 2.6 0 1 1 0 5.2 2.6 2.6 0 0 1 0-5.2z'] },
  play: { fill: ['M7.5 5.3v13.4a.8.8 0 0 0 1.2.7l11-6.7a.8.8 0 0 0 0-1.4l-11-6.7a.8.8 0 0 0-1.2.7z'] },
  pause: { fill: ['M7 5h3.6v14H7z', 'M13.4 5H17v14h-3.6z'] },
  next: { fill: ['M5.5 5.8v12.4a.7.7 0 0 0 1.1.6l9-6.2a.7.7 0 0 0 0-1.2l-9-6.2a.7.7 0 0 0-1.1.6z', 'M16.8 5h2.2v14h-2.2z'] },
  prev: { fill: ['M18.5 5.8v12.4a.7.7 0 0 1-1.1.6l-9-6.2a.7.7 0 0 1 0-1.2l9-6.2a.7.7 0 0 1 1.1.6z', 'M5 5h2.2v14H5z'] },
  shuffle: { line: ['M4 7h3c1.6 0 3 .8 3.9 2.1l2.7 4.8A4.6 4.6 0 0 0 17.5 17H20', 'M4 17h3c1.6 0 3-.8 3.9-2.1l.3-.5', 'M13.4 9.6l.2-.5A4.6 4.6 0 0 1 17.5 7H20', 'M17.6 4.6 20 7l-2.4 2.4', 'M17.6 14.6 20 17l-2.4 2.4'] },
  repeat: { line: ['M5 11V9.5A2.5 2.5 0 0 1 7.5 7H19', 'M16.6 4.6 19 7l-2.4 2.4', 'M19 13v1.5a2.5 2.5 0 0 1-2.5 2.5H5', 'M7.4 19.4 5 17l2.4-2.4'] },
  repeatOne: { line: ['M5 11V9.5A2.5 2.5 0 0 1 7.5 7H19', 'M16.6 4.6 19 7l-2.4 2.4', 'M19 13v1.5a2.5 2.5 0 0 1-2.5 2.5H5', 'M7.4 19.4 5 17l2.4-2.4', 'M10.9 10.9l1.5-.9v4.2'] },
  heart: { line: ['M12 19.4S4.5 15 4.5 9.5A4.1 4.1 0 0 1 12 7.1a4.1 4.1 0 0 1 7.5 2.4c0 5.5-7.5 9.9-7.5 9.9z'] },
  heartFull: { fill: ['M12 20.2S3.8 15.4 3.8 9.5A4.9 4.9 0 0 1 12 6a4.9 4.9 0 0 1 8.2 3.5c0 5.9-8.2 10.7-8.2 10.7z'] },
  download: { line: ['M12 4.5v10', 'M7.8 10.8 12 15l4.2-4.2', 'M5 19.5h14'] },
  downloaded: { fill: ['M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17zm.9 4h-1.8v5.3L9 10.7 7.7 12l4.3 4.3 4.3-4.3-1.3-1.3-2.1 2.1z'] },
  check: { line: ['M5 12.6 9.6 17 19 7.4'] },
  more: { fill: ['M5.5 10.3a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4z', 'M12 10.3a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4z', 'M18.5 10.3a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4z'] },
  plus: { line: ['M12 5v14', 'M5 12h14'] },
  listAdd: { line: ['M4 6.5h13', 'M4 11.5h13', 'M4 16.5h6', 'M17 13.5v7', 'M13.5 17h7'] },
  playNext: { line: ['M4 17h16', 'M4 12.5h9', 'M4 8h9'], fill: ['M16 5.6v6.2l4.6-3.1z'] },
  queue: { line: ['M4 7h16', 'M4 12h16', 'M4 17h9'], fill: ['M16.2 14.2v5.6l4-2.8z'] },
  close: { line: ['M6 6l12 12', 'M18 6 6 18'] },
  down: { line: ['M5.5 9.2 12 15.7l6.5-6.5'] },
  right: { line: ['M9.2 5.5l6.5 6.5-6.5 6.5'] },
  left: { line: ['M14.8 5.5 8.3 12l6.5 6.5'] },
  timer: { line: ['M12 5.8a7.4 7.4 0 1 1 0 14.8 7.4 7.4 0 0 1 0-14.8z', 'M12 9.4v4l2.6 1.6', 'M9.8 3h4.4'] },
  trash: { line: ['M5 7h14', 'M9.4 7V4.6h5.2V7', 'M7 7l.8 12.4h8.4L17 7'] },
  edit: { line: ['M5 19l.8-3.6L15.9 5.3a1.6 1.6 0 0 1 2.3 0l.5.5a1.6 1.6 0 0 1 0 2.3L8.6 18.2z'] },
  external: { line: ['M14 5h5v5', 'M19 5l-8 8', 'M17 13.6V18a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h4.4'] },
  drag: { line: ['M5 9.2h14', 'M5 14.8h14'] },
  note: { line: ['M9 17V6.2l10-2V15', 'M6.6 14.6a2.4 2.4 0 1 1 0 4.8 2.4 2.4 0 0 1 0-4.8z', 'M16.6 12.6a2.4 2.4 0 1 1 0 4.8 2.4 2.4 0 0 1 0-4.8z'] },
  volume: { line: ['M4.5 9.6v4.8H8l4.4 3.8V5.8L8 9.6z', 'M15.6 9.2a4 4 0 0 1 0 5.6', 'M18.2 6.8a7.4 7.4 0 0 1 0 10.4'] },
  save: { line: ['M12 14.6V4.8', 'M8 8.6l4-4 4 4', 'M5 13.4V19h14v-5.6'] },
  history: { line: ['M12 4.6a7.4 7.4 0 1 1 0 14.8 7.4 7.4 0 0 1 0-14.8z', 'M12 8.2v4.2l2.9 1.7'] },
  disc: { line: ['M12 4.2a7.8 7.8 0 1 1 0 15.6 7.8 7.8 0 0 1 0-15.6z', 'M12 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4z'] },
  link: { line: ['M10 14a3.9 3.9 0 0 0 5.6 0l2.8-2.8a3.9 3.9 0 0 0-5.6-5.6l-1.2 1.2', 'M14 10a3.9 3.9 0 0 0-5.6 0l-2.8 2.8a3.9 3.9 0 0 0 5.6 5.6l1.2-1.2'] },
  video: { line: ['M4 6.5h16v11H4z'], fill: ['M10.3 9.4v5.2l4.2-2.6z'] },
  alert: { line: ['M12 4.6a7.4 7.4 0 1 1 0 14.8 7.4 7.4 0 0 1 0-14.8z', 'M12 8.4v4.4', 'M12 15.6v.1'] },
  phone: { line: ['M7.5 3.5h9a1 1 0 0 1 1 1v15a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1z', 'M10.8 17.8h2.4'] },
  up: { line: ['M12 19V5.5', 'M6.5 11 12 5.5 17.5 11'] },
  downArrow: { line: ['M12 5v13.5', 'M6.5 13l5.5 5.5 5.5-5.5'] },
};

export function icon(name, className = '') {
  const def = ICONS[name] || ICONS.note;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', `icon ${className}`.trim());
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const kind of ['line', 'fill']) {
    for (const d of def[kind] || []) {
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', d);
      path.setAttribute('class', kind);
      svg.append(path);
    }
  }
  return svg;
}

/** Emblema propio: la escala de un sintonizador con la aguja encendida. */
export function emblem() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 28 20');
  svg.setAttribute('class', 'emblem');
  svg.setAttribute('aria-hidden', 'true');
  [[2, 8], [7, 12], [12, 8], [22, 12], [27, 8]].forEach(([x, size]) => {
    const line = document.createElementNS(SVG_NS, 'path');
    line.setAttribute('d', `M${x - 0.5} ${20 - size}V20`);
    svg.append(line);
  });
  const needle = document.createElementNS(SVG_NS, 'path');
  needle.setAttribute('d', 'M17 0V20');
  needle.setAttribute('class', 'needle');
  svg.append(needle);
  return svg;
}

export function iconButton(name, label, props = {}) {
  return h('button.icon-btn', { 'aria-label': label, title: label, ...props }, icon(name));
}

export function setIcon(button, name) {
  const old = button.querySelector('svg');
  if (old && old.dataset.name === name) return;
  const next = icon(name);
  next.dataset.name = name;
  if (old) old.replaceWith(next);
  else button.prepend(next);
}

/** Devuelve la dirección solo si es https; cualquier otra cosa (javascript:, data:) queda afuera. */
export function safeHttps(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.href : '';
  } catch {
    return '';
  }
}

export function externalLink(url, ...children) {
  const href = safeHttps(url);
  if (!href) return null;
  return h('a.link', { href, target: '_blank', rel: 'noopener noreferrer' }, ...children);
}

export function fmtTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const s = String(total % 60).padStart(2, '0');
  const m = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3600);
  return hours ? `${hours}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

export function fmtTotal(seconds) {
  const minutes = Math.round((seconds || 0) / 60);
  if (minutes < 1) return '';
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function fmtBytes(bytes) {
  if (!bytes) return '0 MB';
  const mb = bytes / 1048576;
  if (mb >= 1024) return `${(mb / 1024).toFixed(1).replace('.', ',')} GB`;
  return mb >= 10 ? `${Math.round(mb)} MB` : `${mb.toFixed(1).replace('.', ',')} MB`;
}

export function plural(count, one, many) {
  return `${count} ${count === 1 ? one : many}`;
}

export function debounce(fn, wait) {
  let timer;
  const run = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
  run.cancel = () => clearTimeout(timer);
  return run;
}

/** Agrupa llamadas repetidas en un solo cuadro. */
export function perFrame(fn) {
  let pending = false;
  return () => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; fn(); });
  };
}

export function on(target, names, handler) {
  const list = names.split(' ');
  list.forEach((name) => target.addEventListener(name, handler));
  return () => list.forEach((name) => target.removeEventListener(name, handler));
}

export function errorText(error, fallback = 'Algo salió mal. Probá de nuevo.') {
  const message = error && typeof error.message === 'string' ? error.message.trim() : '';
  return message || fallback;
}
