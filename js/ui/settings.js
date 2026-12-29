// Ajustes: sonido, fuentes, almacenamiento, copia de la biblioteca e instalación.
import { h, icon, externalLink, fmtBytes, plural, errorText, fill } from './dom.js';
import { svc } from './services.js';
import { toast } from './panels.js';

const QUALITIES = [
  ['max', 'Máxima', 'FLAC sin pérdida cuando existe. Usa unos 30 MB por tema.'],
  ['high', 'Alta', 'MP3 de hasta 320 kbps. Usa unos 9 MB por tema.'],
  ['saver', 'Ahorro de datos', 'El archivo más liviano que haya. Para cuando la señal es mala.'],
];

const EXTRA_KEYS = { youtube: 'youtubeApiKey', jamendo: 'jamendoClientId' };

export function settingsScreen() {
  const { settings, platform } = svc;
  const { getSetting, setSetting } = settings;
  const cleanups = [];

  const block = (id, title, ...children) => h('section.setting', { id: `ajuste-${id}`, testid: `settings-${id}` }, h('h2', { text: title }), children);

  function toggle(label, note, checked, onchange, testid) {
    const input = h('input.switch', { type: 'checkbox', role: 'switch', testid, 'aria-label': label });
    input.checked = checked;
    input.addEventListener('change', () => onchange(input.checked));
    return h('label.option', null, h('span.option-text', null, h('span', { text: label }), note ? h('span.option-note', { text: note }) : null), input);
  }

  function qualityChoice(key, legend) {
    return h('fieldset.choices', null, h('legend', { text: legend }), QUALITIES.map(([value, name, note]) => {
      const input = h('input.radio', { type: 'radio', name: key, value, testid: `${key}-${value}` });
      input.checked = getSetting(key) === value;
      input.addEventListener('change', () => { if (input.checked) setSetting(key, value); });
      return h('label.option', null, input, h('span.option-text', null, h('span', { text: name }), h('span.option-note', { text: note })));
    }));
  }

  /* ---------- Ecualizador ---------- */
  function equalizer() {
    const { EQ_BANDS, EQ_PRESETS } = svc.eq;
    if (platform.isIOS) {
      return h('p.setting-text', { testid: 'eq-ios', text: 'En iPhone no está disponible: iOS corta el sonido al bloquear la pantalla cuando una aplicación web procesa el audio. Preferimos que la música siga sonando.' });
    }
    if (!platform.canUseWebAudio || !EQ_BANDS.length) {
      return h('p.setting-text', { text: 'Este navegador no permite procesar el audio, así que el ecualizador no está disponible.' });
    }
    const box = h('div.eq', { testid: 'equalizer' });
    const presets = h('select.field', { 'aria-label': 'Ajuste predefinido', testid: 'eq-preset' },
      EQ_PRESETS.map((preset) => h('option', { value: preset.id, text: preset.name })),
      h('option', { value: 'custom', text: 'A medida' }));
    const bands = EQ_BANDS.map((frequency, index) => {
      const name = frequency >= 1000 ? `${frequency / 1000} kHz` : `${frequency} Hz`;
      const value = h('output.eq-value');
      const input = h('input.range', { type: 'range', min: '-12', max: '12', step: '1', 'aria-label': `${name}, en decibeles`, testid: `eq-band-${index}` });
      const paint = () => {
        const gain = Number(input.value);
        value.textContent = `${gain > 0 ? '+' : ''}${gain} dB`;
        input.setAttribute('aria-valuetext', `${gain} decibeles`);
        input.style.setProperty('--fill', `${((gain + 12) / 24) * 100}%`);
      };
      input.addEventListener('input', () => {
        paint();
        const gains = getSetting('eqGains');
        gains[index] = Number(input.value);
        setSetting('eqGains', gains);
        setSetting('eqPreset', 'custom');
        presets.value = 'custom';
      });
      return { input, paint, row: h('div.eq-band', null, h('span.eq-name', { text: name }), input, value) };
    });
    const sync = () => {
      const gains = getSetting('eqGains') || [];
      bands.forEach(({ input, paint }, index) => { input.value = String(Math.round(gains[index] || 0)); paint(); });
      const preset = getSetting('eqPreset');
      presets.value = EQ_PRESETS.some((item) => item.id === preset) ? preset : 'custom';
      box.classList.toggle('is-off', !getSetting('eqEnabled'));
    };
    presets.addEventListener('change', () => {
      const preset = EQ_PRESETS.find((item) => item.id === presets.value);
      if (preset) setSetting('eqGains', [...preset.gains]);
      setSetting('eqPreset', presets.value);
      sync();
    });
    box.append(
      toggle('Usar el ecualizador', 'Apagado, el audio llega tal como es el archivo: es la opción más fiel.', getSetting('eqEnabled'), (value) => { setSetting('eqEnabled', value); sync(); }, 'eq-toggle'),
      h('div.eq-panel', null, h('label.field-label', null, 'Ajuste predefinido', presets), h('div.eq-bands', null, bands.map(({ row }) => row))));
    sync();
    return box;
  }

  /* ---------- Fundido ---------- */
  function crossfade() {
    if (platform.isIOS) return h('p.setting-text', { text: 'En iPhone no está disponible: iOS no deja que una aplicación web cambie el volumen.' });
    const value = h('output.eq-value');
    const input = h('input.range', { type: 'range', min: '0', max: '12', step: '1', value: String(getSetting('crossfade')), 'aria-label': 'Segundos de fundido', testid: 'crossfade' });
    const paint = () => {
      const seconds = Number(input.value);
      value.textContent = seconds ? `${seconds} s` : 'No';
      input.setAttribute('aria-valuetext', seconds ? plural(seconds, 'segundo', 'segundos') : 'Sin fundido');
      input.style.setProperty('--fill', `${(seconds / 12) * 100}%`);
    };
    input.addEventListener('input', () => { paint(); setSetting('crossfade', Number(input.value)); });
    paint();
    return [
      h('p.setting-text', { text: 'Mezcla el final de un tema con el comienzo del siguiente. En No, cada tema suena completo.' }),
      h('div.eq-band', null, h('span.eq-name', { text: 'Fundido' }), input, value)];
  }

  /* ---------- Fuentes ---------- */
  function keyField(id, label, steps) {
    const key = EXTRA_KEYS[id];
    const state = h('span.key-state');
    const paint = () => {
      const has = Boolean(getSetting(key));
      state.textContent = has ? 'Clave guardada en este equipo' : 'Sin clave';
      state.classList.toggle('is-on', has);
    };
    const input = h('input.field', { type: 'text', value: getSetting(key) || '', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', testid: `key-${id}`, 'aria-label': label });
    const form = h('form.key-form', { onsubmit: (event) => {
      event.preventDefault();
      setSetting(key, input.value.trim());
      paint();
      toast(input.value.trim() ? 'Clave guardada. Ya podés buscar.' : 'Clave borrada.');
    } }, input, h('button.btn.btn-primary', { type: 'submit', testid: `key-${id}-save` }, 'Guardar'));
    paint();
    return h('div.key', { id: `ajuste-${id}` },
      h('p.key-label', null, label, state), form,
      h('details.help', null, h('summary', { text: 'Cómo conseguirla gratis' }), h('ol', null, steps.map((step) => h('li', null, step)))));
  }

  const strong = (text) => h('strong', { text });
  const keyFields = {
    youtube: () => keyField('youtube', 'Clave de YouTube', [
      ['Entrá a ', externalLink('https://console.cloud.google.com/', 'console.cloud.google.com'), ' con tu cuenta de Google y creá un proyecto.'],
      ['En ', strong('APIs y servicios > Biblioteca'), ', buscá ', strong('YouTube Data API v3'), ' y habilitala.'],
      ['En ', strong('Credenciales'), ', elegí ', strong('Crear credenciales > Clave de API'), '.'],
      ['Editá la clave: permitila solo para la ', strong('YouTube Data API v3'), ' y para el sitio ', h('code', { text: `${location.origin}/*` }), '. Así nadie más la puede usar.'],
      ['Copiala, pegala acá arriba y tocá Guardar. Alcanza para unas 100 búsquedas por día.'],
    ]),
    jamendo: () => keyField('jamendo', 'Client ID de Jamendo', [
      ['Creá una cuenta en ', externalLink('https://devportal.jamendo.com/', 'devportal.jamendo.com'), '.'],
      ['Agregá una aplicación. En el nombre y la descripción podés poner cualquier cosa.'],
      ['Copiá el ', strong('Client ID'), ', pegalo acá arriba y tocá Guardar.'],
    ]),
  };

  function sourcesList() {
    const known = svc.sources.SOURCES.filter((source) => source.id !== 'local');
    if (!known.length) return h('p.setting-text', { text: 'No se pudo cargar la lista de fuentes. Recargá la aplicación.' });
    return known.map((source) => h('div.source', null,
      toggle(source.name, source.description, (getSetting('sources') || {})[source.id] !== false,
        (value) => setSetting('sources', { ...getSetting('sources'), [source.id]: value }), `source-${source.id}`),
      keyFields[source.id]?.() || null));
  }

  /* ---------- Almacenamiento ---------- */
  function storage() {
    const box = h('div', { testid: 'storage' });
    const draw = async () => {
      let usage;
      try { usage = await svc.downloads.getUsage(); } catch { return; }
      const { used, persisted } = usage;
      fill(box,
        h('p.setting-text', null, strong(fmtBytes(used)), ' usados.'),
        h('p.setting-text', { text: persisted ? 'El navegador se comprometió a no borrar tu música por falta de espacio.' : 'Si al equipo le falta espacio, el navegador podría borrar tu música guardada.' }),
        h('div.actions', null,
          persisted ? null : h('button.btn', { testid: 'persist', onclick: async () => {
            const granted = await svc.downloads.requestPersistence().catch(() => false);
            toast(granted ? 'Listo: tu música queda protegida.' : 'El navegador no lo permitió. Suele aceptarlo después de instalar la aplicación.');
            draw();
          } }, 'Proteger lo guardado'),
          h('a.btn', { href: '#/biblioteca/descargas' }, 'Ver descargas')));
    };
    draw();
    svc.downloads.addEventListener('change', draw);
    cleanups.push(() => svc.downloads.removeEventListener('change', draw));
    return box;
  }

  /* ---------- Copia de la biblioteca ---------- */
  function backup() {
    const input = h('input', { type: 'file', accept: '.json,application/json', hidden: true, testid: 'import-library-input' });
    input.addEventListener('change', async () => {
      const [file] = input.files;
      input.value = '';
      if (!file) return;
      try {
        const { playlists, likes } = await svc.library.importLibrary(file);
        toast(`Se importaron ${plural(playlists, 'lista', 'listas')} y ${plural(likes, 'favorito', 'favoritos')}.`);
      } catch (error) { toast(errorText(error, 'Ese archivo no es una biblioteca de SpotyFree.'), { kind: 'error' }); }
    });
    const save = async () => {
      try {
        const blob = await svc.library.exportLibrary();
        const url = URL.createObjectURL(blob);
        const link = h('a', { href: url, download: `spotyfree-biblioteca-${new Date().toISOString().slice(0, 10)}.json` });
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      } catch (error) { toast(errorText(error), { kind: 'error' }); }
    };
    return [
      h('p.setting-text', { text: 'Guarda en un archivo tus listas y Me gusta, para pasarlos a otro equipo. La música descargada no se incluye.' }),
      h('div.actions', null,
        h('button.btn', { testid: 'export-library', onclick: save }, icon('save'), 'Exportar biblioteca'),
        h('button.btn', { testid: 'import-library', onclick: () => input.click() }, icon('download'), 'Importar biblioteca')),
      input];
  }

  /* ---------- Instalar ---------- */
  function install() {
    const box = h('div');
    const steps = (title, open, items) => h('details.help', { open }, h('summary', { text: title }), h('ol', null, items.map((item) => h('li', null, item))));
    const draw = () => {
      fill(box,
        platform.isStandalone ? h('p.setting-text', { text: 'Ya la estás usando instalada.' })
          : h('p.setting-text', { text: 'Instalada se abre como cualquier aplicación, a pantalla completa y sin conexión.' }),
        svc.pwa.canInstall() ? h('div.actions', null, h('button.btn.btn-primary', { testid: 'install', onclick: async () => {
          const accepted = await svc.pwa.promptInstall();
          if (accepted) toast('SpotyFree se está instalando.');
        } }, icon('phone'), 'Instalar SpotyFree')) : '',
        steps('En Android (Chrome)', !platform.isIOS, [
          ['Tocá el menú de tres puntos del navegador.'],
          ['Elegí ', strong('Instalar app'), ' o ', strong('Agregar a la pantalla principal'), '.'],
          ['Confirmá. El ícono aparece junto a tus otras aplicaciones.'],
        ]),
        steps('En iPhone (Safari)', platform.isIOS, [
          ['Abrí esta página en Safari y tocá ', strong('Compartir'), ' (el cuadrado con la flecha hacia arriba).'],
          ['Elegí ', strong('Agregar a Inicio'), '.'],
          ['Tocá ', strong('Agregar'), ' y abrí SpotyFree desde el ícono nuevo.'],
          ['Hacelo antes de descargar música: lo guardado en Safari no pasa a la aplicación instalada.'],
        ]));
    };
    draw();
    const stop = svc.pwa.onInstallChange(draw);
    cleanups.push(() => stop?.());
    return box;
  }

  const el = h('div.screen.settings', null,
    h('h1', { text: 'Ajustes' }),
    block('calidad', 'Calidad de sonido', qualityChoice('streamQuality', 'Al escuchar'), qualityChoice('downloadQuality', 'Al descargar')),
    block('ecualizador', 'Ecualizador', equalizer()),
    block('fundido', 'Fundido entre temas', crossfade()),
    block('fuentes', 'Fuentes de música', sourcesList()),
    block('almacenamiento', 'Almacenamiento', storage()),
    block('biblioteca', 'Tu biblioteca', backup()),
    block('instalar', 'Instalar en el teléfono', install()),
    h('p.setting-text.only-keyboard', null, 'Con teclado: ', h('kbd', { text: 'Espacio' }), ' pausa, ', h('kbd', { text: '←' }), ' y ', h('kbd', { text: '→' }), ' mueven 5 segundos, con ', h('kbd', { text: 'Mayús' }), ' cambian de tema.'));

  return {
    title: 'Ajustes',
    el,
    onShow(route) {
      const target = route.args[0] && el.querySelector(`#ajuste-${CSS.escape(route.args[0])}`);
      if (!target) return;
      const help = target.matches('.key') ? target.querySelector('details') : null;
      if (help && !target.querySelector('input').value) help.open = true;
      requestAnimationFrame(() => {
        target.scrollIntoView({ block: 'start' });
        target.classList.add('is-target');
        setTimeout(() => target.classList.remove('is-target'), 1600);
      });
    },
    destroy: () => cleanups.forEach((run) => run()),
  };
}
