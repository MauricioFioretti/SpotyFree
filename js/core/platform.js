const agent = navigator.userAgent || '';

// iPadOS se presenta como una Mac; las Mac de verdad no tienen pantalla táctil.
const isTouchMac = /Macintosh|MacIntel/.test(`${agent} ${navigator.platform || ''}`) && navigator.maxTouchPoints > 1;

export const isIOS = /iPhone|iPad|iPod/.test(agent) || isTouchMac;

export const isStandalone =
  navigator.standalone === true ||
  ['standalone', 'fullscreen', 'minimal-ui'].some((mode) => window.matchMedia(`(display-mode: ${mode})`).matches);

// En iOS el audio que pasa por Web Audio se corta al bloquear la pantalla (WebKit 291892).
export const canUseWebAudio = !isIOS && typeof window.AudioContext === 'function';
