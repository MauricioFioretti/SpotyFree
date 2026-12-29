// Internet Archive: discos de sellos libres y recitales, muchos en FLAC.
// Cada función recibe `ctx` (ver index.js): ctx.get(url) devuelve JSON y ctx.deadline marca hasta cuándo esperar.

const SITE = 'https://archive.org';
const FIELDS = ['identifier', 'title', 'creator', 'year', 'date', 'licenseurl', 'collection'];
const FLAC = 'format:(Flac OR "24bit Flac")';

const SPOKEN_WORD = [
  'librivoxaudio', 'oldtimeradio', 'radioprograms', 'audio_religion', 'audio_sermons',
  'audio_bookspoetry', 'podcasts', 'podcasts_miscellaneous', 'audio_podcast', 'audio_news', 'folksoundomy_podfic',
];

// Este filtro va en TODAS las búsquedas: sellos libres y recitales autorizados, sin acceso restringido.
// No alcanza con que el ítem declare una licencia libre: cualquiera sube discos comerciales con una falsa.
const FREE = [
  // Los recitales no son mediatype:audio. Pidiendo solo "audio", etree devuelve cero resultados.
  'mediatype:(audio OR etree)',
  'collection:(netlabels OR etree)',
  'NOT access-restricted-item:true',
  `NOT collection:(${SPOKEN_WORD.join(' OR ')})`,
];

const KINDS = {
  '24bit flac': { mime: 'audio/flac', label: 'FLAC 24-bit', lossless: true },
  flac: { mime: 'audio/flac', label: 'FLAC', lossless: true },
  'apple lossless audio': { mime: 'audio/mp4; codecs="alac"', label: 'ALAC', lossless: true },
  wave: { mime: 'audio/wav', label: 'WAV', lossless: true },
  aiff: { mime: 'audio/aiff', label: 'AIFF', lossless: true },
  opus: { mime: 'audio/ogg; codecs="opus"', label: 'Opus', lossless: false },
  'mpeg-4 audio': { mime: 'audio/mp4', label: 'AAC', lossless: false },
  'ogg vorbis': { mime: 'audio/ogg', label: 'OGG', lossless: false },
};
const LOSSLESS_ORDER = ['FLAC 24-bit', 'FLAC', 'ALAC', 'WAV', 'AIFF'];
// Cada tanto archive.org deja un pedido colgado mientras el siguiente contesta en un segundo.
const REPEAT_MS = 3000;
const PATIENCE_MS = 2000;
const LONG_MIX_SECONDS = 20 * 60; // programas de radio y sesiones de DJ: van después de las canciones
const LOSSY_FILE = /\.(mp3|ogg|oga|opus|m4a|aac|mp4|wma|ra|rm)$/i;

const asList = (value) => (Array.isArray(value) ? value : value == null ? [] : [value]);

// Hay ítems cargados con la codificación equivocada: "DurÃ¡n" en lugar de "Durán".
function repairEncoding(value) {
  return value.replace(/[\u00c2-\u00f4][\u0080-\u00bf]+/g, (broken) => {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(broken, (char) => char.charCodeAt(0)));
    } catch {
      return broken;
    }
  });
}

const text = (value) => repairEncoding(asList(value).join(', ').trim());
const stem = (name) => name.replace(/\.[^./]+$/, '');
const naturalOrder = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });

// "350.09", "05:50" o "1:02:03"
const parseLength = (value) => text(value).split(':').reduce((total, part) => total * 60 + (parseFloat(part) || 0), 0);

// Palabras sueltas y en minúscula, para que nada de lo escrito se lea como operador de la búsqueda.
const wordsOf = (query) => (query.toLowerCase().match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) ?? []).slice(0, 8);

// Saca el "01 " del comienzo y el "->" con que los recitales marcan temas enganchados.
const tidyTitle = (title) => title.replace(/^0\d[\s.)_-]+(?=\S)/, '').replace(/(\S)\s*-?>+\s*$/, '$1');

// Si falta el artista, suele estar en el título: "[sello01] Artista - Título".
function splitArtist(title, artist) {
  const [, name, rest] = (!artist && /^(?:\[[^\]]*\]\s*)?(.+?)\s+[-–]\s+(.+)$/.exec(title)) || [];
  return name ? { title: rest, artist: name } : { title, artist };
}

const plain = (value) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const isCurated = (item) => asList(item.collection).some((name) => name === 'netlabels' || name === 'etree');

// Para enlaces pegados por el usuario se acepta también un ítem con licencia libre declarada.
const isFree = (item) => !/^true$/i.test(text(item['access-restricted-item']))
  && ['audio', 'etree'].includes(item.mediatype)
  && (isCurated(item) || /creativecommons|publicdomain/i.test(text(item.licenseurl)));

function toAlbum(item) {
  return {
    id: `archive:album:${item.identifier}`,
    source: 'archive',
    ...splitArtist(text(item.title) || item.identifier, text(item.creator)),
    artwork: `${SITE}/services/img/${encodeURIComponent(item.identifier)}`,
    year: text(item.year || item.date).slice(0, 4),
    license: text(item.licenseurl),
    permalink: `${SITE}/details/${encodeURIComponent(item.identifier)}`,
  };
}

async function find(ctx, clauses, { limit, page = 1, sort = 'downloads desc' }) {
  const params = new URLSearchParams({ q: [...FREE, ...clauses].join(' AND '), rows: limit, page, output: 'json' });
  for (const field of FIELDS) params.append('fl[]', field);
  params.append('sort[]', sort);
  const json = await ctx.get(`${SITE}/advancedsearch.php?${params}`, {
    // Ante una consulta que no entiende, contesta 200 con un error adentro.
    isValid: (body) => Array.isArray(body?.response?.docs),
    repeatAfter: REPEAT_MS,
  });
  return json.response.docs.filter((item) => item.identifier);
}

const readMetadata = (ctx, identifier) => ctx.get(
  `${SITE}/metadata/${encodeURIComponent(identifier)}`,
  { repeatAfter: REPEAT_MS },
);

function toFormat(file, identifier) {
  const name = text(file.format).toLowerCase();
  const mp3 = /^(?:(\d+)kbps |vbr )?mp3$/.exec(name);
  const kind = mp3 ? { mime: 'audio/mpeg', lossless: false } : KINDS[name];
  if (!kind) return null;

  const size = Number(file.size) || 0;
  const seconds = parseLength(file.length);
  const measured = size && seconds ? Math.round((size * 8) / seconds / 1000) : 0;
  const bitrate = Number(mp3?.[1]) || Math.round(Number(file.bitrate)) || measured;
  const path = file.name.split('/').map(encodeURIComponent).join('/');
  return {
    url: `${SITE}/download/${encodeURIComponent(identifier)}/${path}`,
    mime: kind.mime,
    // Un "VBR MP3" de 320 kbps parejos es en realidad de tasa constante.
    label: kind.label ?? (mp3[1] || bitrate === 320 ? `MP3 ${bitrate}` : 'MP3 VBR'),
    lossless: kind.lossless,
    bitrate,
    size,
  };
}

// Sigue la cadena hasta el archivo que subió el autor: un derivado puede salir de otro derivado.
function uploadedName(file, byName) {
  let current = file;
  for (let step = 0; step < 5 && current.source === 'derivative'; step += 1) {
    const [parent] = asList(current.original);
    if (!parent) break;
    if (!byName.has(parent)) return parent;
    current = byName.get(parent);
  }
  return current.name;
}

function groupByRecording(files) {
  const byName = new Map(files.map((file) => [file.name, file]));
  const groups = new Map();
  for (const file of files) {
    if (file.private === 'true' || file.private === true) continue;
    const origin = uploadedName(file, byName);
    const key = stem(origin);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ file, origin });
  }
  // "tema_320.mp3" al lado de "tema.flac" es la misma grabación en otra calidad.
  for (const [key, members] of groups) {
    const base = key.replace(/[_-](?:vbr|(?:64|96|128|160|192|256|320)(?:kbps|kb|k)?)$/i, '');
    if (base !== key && groups.has(base)) {
      groups.get(base).push(...members);
      groups.delete(key);
    }
  }
  return groups;
}

// De mejor a peor. Lo recomprimido desde un archivo con pérdida nunca supera a su original.
function rankOf({ file, origin, format }) {
  if (format.lossless) return 100000 - LOSSLESS_ORDER.indexOf(format.label);
  const recompressed = file.source === 'derivative' && LOSSY_FILE.test(origin);
  return format.bitrate - (recompressed ? 10000 : 0);
}

function toTrack(key, members, item) {
  const options = members
    .map((member) => ({ ...member, format: toFormat(member.file, item.identifier) }))
    // Un FLAC hecho a partir de un MP3 pesa más y no suena mejor: no es "sin pérdida".
    .filter(({ format, file, origin }) => format
      && !(format.lossless && file.source === 'derivative' && LOSSY_FILE.test(origin)))
    .sort((a, b) => rankOf(b) - rankOf(a));
  if (!options.length) return null;

  // Las etiquetas a veces están solo en uno de los archivos del grupo.
  const tag = (...fields) => {
    for (const field of fields) {
      const holder = members.find(({ file }) => text(file[field]));
      if (holder) return text(holder.file[field]);
    }
    return '';
  };
  const fileName = key.split('/').pop();
  const readableName = fileName.replace(/_+/g, ' ').replace(/^\d{1,3}\s*[-.)]?\s+(?=\S)/, '').trim();
  // La duración sale de lo que se va a reproducir: la del original puede estar mal calculada.
  const duration = options.map(({ file }) => parseLength(file.length)).find((seconds) => seconds > 0) ?? 0;

  return {
    key,
    number: parseInt(tag('track'), 10) || 0,
    track: {
      id: `archive:${item.identifier}/${key}`,
      source: 'archive',
      sourceId: `${item.identifier}/${key}`,
      ...splitArtist(tidyTitle(tag('title') || readableName || fileName), tag('artist', 'creator') || text(item.creator)),
      album: text(item.title) || item.identifier,
      duration: Math.round(duration),
      artwork: `${SITE}/services/img/${encodeURIComponent(item.identifier)}`,
      downloadable: true,
      license: text(item.licenseurl),
      permalink: `${SITE}/details/${encodeURIComponent(item.identifier)}`,
      formats: options.map(({ format }) => format),
    },
  };
}

function readTracks(metadata) {
  const item = metadata.metadata;
  const files = (metadata.files ?? []).filter((file) => file.name);
  const entries = [...groupByRecording(files)]
    .map(([key, members]) => toTrack(key, members, item))
    .filter(Boolean);

  // Con varios discos la numeración se repite; ahí el nombre del archivo es más confiable.
  const numbers = new Set(entries.map((entry) => entry.number));
  const numbered = !numbers.has(0) && numbers.size === entries.length;
  entries.sort((a, b) => (numbered ? a.number - b.number : naturalOrder.compare(a.key, b.key)));
  return entries.map((entry) => entry.track);
}

const countMatches = (value, words) => {
  const target = plain(value);
  return words.filter((word) => target.includes(plain(word))).length;
};

// Abre los primeros discos en paralelo. Un solo ítem lento puede tardar casi un minuto:
// pasado un rato alcanza con tener la mitad, y nunca se espera más allá del límite de la fuente.
async function openAlbums(ctx, items) {
  const found = new Map();
  await new Promise((resolve) => {
    let waiting = items.length;
    let patient = true;
    const check = () => {
      if (!waiting || (!patient && found.size >= items.length / 2)) resolve();
    };
    setTimeout(() => { patient = false; check(); }, PATIENCE_MS);
    setTimeout(resolve, Math.max(0, ctx.deadline - Date.now() - 400));
    items.forEach((item, index) => readMetadata(ctx, item.identifier)
      .then((metadata) => { if (metadata.metadata) found.set(index, readTracks(metadata)); })
      .catch(() => {})
      .finally(() => { waiting -= 1; check(); }));
    check();
  });
  return found;
}

async function tracksFrom(ctx, items, words, limit) {
  const found = await openAlbums(ctx, items);

  const seen = new Set();
  const isNew = ({ title, artist, duration }) => {
    const mark = plain(`${title}|${artist}|${duration}`);
    return !seen.has(mark) && seen.add(mark);
  };
  const candidates = [...found].sort(([a], [b]) => a - b).flatMap(([album, tracks]) => tracks.filter(isNew).map((track, position) => {
    const score = 3 * countMatches(track.title, words) + 2 * countMatches(track.artist, words)
      + countMatches(track.album, words) - (track.duration > LONG_MIX_SECONDS ? 4 : 0);
    return { track, album, position, score };
  }));
  candidates.sort((a, b) => b.score - a.score || a.position - b.position || a.album - b.album);

  // Primero unos pocos temas de cada disco, para que uno solo no ocupe toda la lista.
  const perAlbum = new Map();
  const isExtra = new Map(candidates.map((candidate) => {
    const count = (perAlbum.get(candidate.album) ?? 0) + 1;
    perAlbum.set(candidate.album, count);
    return [candidate, count > 3];
  }));
  candidates.sort((a, b) => isExtra.get(a) - isExtra.get(b));
  return candidates.slice(0, limit).map(({ track }) => track);
}

export async function search(ctx, query, limit) {
  const words = wordsOf(query);
  if (!words.length) return { tracks: [], albums: [] };
  const lookIn = (...fields) => words.map((word) => `(${fields.map((field) => `${field}:(${word})`).join(' OR ')})`);
  let items = await find(ctx, lookIn('title', 'creator', 'subject'), { limit });
  // El nombre de una canción suele estar solo en la descripción del disco.
  if (!items.length) items = await find(ctx, lookIn('title', 'creator', 'description'), { limit });

  const named = (item) => countMatches(`${text(item.title)} ${text(item.creator)}`, words);
  const first = [...items].sort((a, b) => named(b) - named(a)).slice(0, 6);
  return { tracks: await tracksFrom(ctx, first, words, limit), albums: items.map(toAlbum) };
}

// Discos o recitales sin pérdida para el inicio. `page` permite ir rotando la selección.
export async function losslessAlbums(ctx, { collection, limit = 20, page = 1, sort }) {
  const clauses = [`collection:${collection}`, FLAC];
  // Los ítems gigantes son compilados de cientos de archivos que tardan casi un minuto en abrir.
  if (collection === 'netlabels') clauses.push('item_size:[1 TO 4000000000]');
  return (await find(ctx, clauses, { limit, page, sort })).map(toAlbum);
}

export async function browse(ctx, subject, limit) {
  // Torn Flesh es un sello de gore explícito: se puede buscar, pero no se recomienda.
  const clauses = [`subject:(${subject})`, 'NOT collection:tornfleshrecords'];
  return { tracks: [], albums: (await find(ctx, clauses, { limit })).map(toAlbum) };
}

export async function getAlbum(ctx, identifier) {
  const metadata = await readMetadata(ctx, identifier);
  const item = metadata.metadata;
  // Un identificador que no existe responde 200 con un objeto vacío.
  if (!item) throw ctx.error('Ese disco no existe o ya no está disponible en archive.org.');
  if (metadata.is_dark || !isFree(item)) {
    throw ctx.error('Ese material de archive.org no es de libre distribución, así que no se puede agregar.');
  }
  return { album: toAlbum(item), tracks: readTracks(metadata) };
}

// Enlaces del tipo archive.org/details/<ítem> o archive.org/download/<ítem>/<archivo>.
export async function importLink(ctx, url) {
  const [section, identifier, ...rest] = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (!['details', 'download', 'embed', 'metadata'].includes(section) || !identifier) {
    throw ctx.error('Ese enlace de archive.org no lleva a un disco ni a un recital.');
  }
  const { album, tracks } = await getAlbum(ctx, identifier);
  const wanted = tracks.filter((track) => rest.length && track.sourceId === `${identifier}/${stem(rest.join('/'))}`);
  return wanted.length ? { title: wanted[0].title, tracks: wanted } : { title: album.title, tracks };
}
