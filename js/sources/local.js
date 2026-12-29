// Lee las etiquetas de los archivos propios. Con file.slice se piden solo las partes necesarias,
// así un FLAC de 200 MB no pasa entero por la memoria.

const MAX_TAG_BYTES = 40 * 1024 * 1024; // etiquetas con carátula incluida

const KINDS = {
  mp3: { mime: 'audio/mpeg', label: 'MP3', lossless: false },
  flac: { mime: 'audio/flac', label: 'FLAC', lossless: true },
  m4a: { mime: 'audio/mp4', label: 'AAC', lossless: false },
  mp4: { mime: 'audio/mp4', label: 'AAC', lossless: false },
  aac: { mime: 'audio/aac', label: 'AAC', lossless: false },
  ogg: { mime: 'audio/ogg', label: 'OGG', lossless: false },
  oga: { mime: 'audio/ogg', label: 'OGG', lossless: false },
  opus: { mime: 'audio/ogg', label: 'Opus', lossless: false },
  wav: { mime: 'audio/wav', label: 'WAV', lossless: true },
  aif: { mime: 'audio/aiff', label: 'AIFF', lossless: true },
  aiff: { mime: 'audio/aiff', label: 'AIFF', lossless: true },
};

// ---------- Lectura de bytes ----------

const read = async (file, start, end) => new Uint8Array(await file.slice(start, end).arrayBuffer());

const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const uint32 = (bytes, at) => viewOf(bytes).getUint32(at);
const ascii = (bytes, start, end) => String.fromCharCode(...bytes.subarray(start, end));
const utf8 = (bytes) => new TextDecoder('utf-8').decode(bytes);

// Enteros de ID3: 7 bits útiles por byte.
const synchsafe = (bytes, at) => ((bytes[at] & 127) << 21) | ((bytes[at + 1] & 127) << 14)
  | ((bytes[at + 2] & 127) << 7) | (bytes[at + 3] & 127);

function concat(parts) {
  const output = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    output.set(part, at);
    at += part.length;
  }
  return output;
}

// El tipo de imagen se decide por su contenido, no por lo que declara la etiqueta.
function toImage(bytes) {
  const start = ascii(bytes, 0, 12);
  let type = '';
  if (start.startsWith('\xff\xd8\xff')) type = 'image/jpeg';
  else if (start.startsWith('\x89PNG')) type = 'image/png';
  else if (start.startsWith('GIF8')) type = 'image/gif';
  else if (start.startsWith('RIFF') && start.endsWith('WEBP')) type = 'image/webp';
  return type ? new Blob([bytes], { type }) : null;
}

// ---------- ID3 ----------

// Muchas etiquetas dicen "latin1" pero tienen UTF-8 adentro.
function decodeLegacy(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

function decodeText(encoding, bytes) {
  if (encoding === 1) {
    const bigEndian = (bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0 && bytes[1] !== 0);
    return new TextDecoder(bigEndian ? 'utf-16be' : 'utf-16le').decode(bytes);
  }
  if (encoding === 2) return new TextDecoder('utf-16be').decode(bytes);
  return encoding === 3 ? utf8(bytes) : decodeLegacy(bytes);
}

// Los valores múltiples vienen separados por un carácter nulo.
const readTextFrame = (body) => decodeText(body[0], body.subarray(1))
  .replace(/\uFEFF/g, '').split('\0').map((part) => part.trim()).filter(Boolean).join(', ');

function removeUnsync(bytes) {
  const output = new Uint8Array(bytes.length);
  let length = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    output[length] = bytes[i];
    length += 1;
    if (bytes[i] === 0xff && bytes[i + 1] === 0) i += 1;
  }
  return output.subarray(0, length);
}

function readPictureFrame(body, version) {
  let at = 1;
  if (version === 2) at += 3;
  else at = body.indexOf(0, 1) + 1;
  if (at === 0) return null;
  const kind = body[at];
  at += 1;
  // La descripción termina en un nulo, que en UTF-16 ocupa dos bytes.
  const wide = body[0] === 1 || body[0] === 2;
  while (at < body.length && (body[at] !== 0 || (wide && body[at + 1] !== 0))) at += wide ? 2 : 1;
  const image = toImage(body.subarray(at + (wide ? 2 : 1)));
  return image && { kind, image };
}

function frameSize(data, at, version) {
  if (version === 2) return (data[at + 3] << 16) | (data[at + 4] << 8) | data[at + 5];
  const plain = uint32(data, at + 4);
  if (version === 3) return plain;
  const safe = synchsafe(data, at + 4);
  if (safe === plain) return safe;
  // iTunes escribió durante años tamaños comunes en etiquetas 2.4: vale el que cae en otro campo.
  const landsWell = (size) => {
    const next = at + 10 + size;
    return next === data.length || (next < data.length && (data[next] === 0 || /^[A-Z0-9]{4}$/.test(ascii(data, next, next + 4))));
  };
  return !landsWell(safe) && landsWell(plain) ? plain : safe;
}

// Quita lo que cada campo puede agregar delante de su contenido; null si está cifrado o comprimido.
function frameBody(data, at, size, version, unsynced) {
  if (version === 2) return data.subarray(at + 6, at + 6 + size);
  const flags = data[at + 9];
  let body = data.subarray(at + 10, at + 10 + size);
  if (version === 3) {
    if (flags & 0xc0) return null;
    return flags & 0x20 ? body.subarray(1) : body;
  }
  if (flags & 0x0c) return null;
  if (flags & 0x40) body = body.subarray(1);
  if (flags & 0x01) body = body.subarray(4);
  return flags & 0x02 || unsynced ? removeUnsync(body) : body;
}

const ID3_FIELDS = {
  TIT2: 'title', TT2: 'title', TPE1: 'artist', TP1: 'artist', TPE2: 'albumArtist', TP2: 'albumArtist',
  TALB: 'album', TAL: 'album',
};

async function readId3v2(file) {
  const header = await read(file, 0, 10);
  if (header.length < 10 || ascii(header, 0, 3) !== 'ID3') return null;
  const version = header[3];
  const flags = header[5];
  const size = synchsafe(header, 6);
  const tags = { end: 10 + size + (version === 4 && flags & 0x10 ? 10 : 0) };
  if (version < 2 || version > 4 || size > MAX_TAG_BYTES) return tags;

  let data = await read(file, 10, 10 + size);
  const unsynced = Boolean(flags & 0x80);
  if (unsynced && version < 4) data = removeUnsync(data);
  let at = 0;
  if (version > 2 && flags & 0x40) at = version === 4 ? synchsafe(data, 0) : uint32(data, 0) + 4;

  const headerSize = version === 2 ? 6 : 10;
  let cover = null;
  while (at + headerSize < data.length) {
    const id = ascii(data, at, at + (version === 2 ? 3 : 4));
    if (!/^[A-Z0-9]+$/.test(id)) break; // empezó el relleno
    const length = frameSize(data, at, version);
    const body = frameBody(data, at, length, version, unsynced);
    at += headerSize + length;
    if (!body?.length) continue;
    if (ID3_FIELDS[id]) tags[ID3_FIELDS[id]] ??= readTextFrame(body);
    // Se prefiere la tapa (tipo 3) a cualquier otra imagen.
    else if ((id === 'APIC' || id === 'PIC') && cover?.kind !== 3) {
      const picture = readPictureFrame(body, version);
      if (picture && (!cover || picture.kind === 3)) cover = picture;
    }
  }
  tags.artist ||= tags.albumArtist;
  tags.artwork = cover?.image;
  return tags;
}

async function readId3v1(file) {
  if (file.size < 128) return null;
  const bytes = await read(file, file.size - 128, file.size);
  if (ascii(bytes, 0, 3) !== 'TAG') return null;
  const field = (start) => {
    const raw = bytes.subarray(start, start + 30);
    const end = raw.indexOf(0);
    return decodeLegacy(end < 0 ? raw : raw.subarray(0, end)).trim();
  };
  return { title: field(3), artist: field(33), album: field(63) };
}

// ---------- MP3 ----------

const KBPS_MPEG1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const KBPS_MPEG2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const SAMPLE_RATES = [44100, 48000, 32000];

function parseFrame(bytes, at) {
  if (at + 4 > bytes.length || bytes[at] !== 0xff || (bytes[at + 1] & 0xe0) !== 0xe0) return null;
  const version = (bytes[at + 1] >> 3) & 3; // 3: MPEG-1, 2: MPEG-2, 0: MPEG-2.5
  const isLayer3 = ((bytes[at + 1] >> 1) & 3) === 1;
  if (version === 1 || !isLayer3) return null;
  const bitrate = (version === 3 ? KBPS_MPEG1 : KBPS_MPEG2)[bytes[at + 2] >> 4];
  const baseRate = SAMPLE_RATES[(bytes[at + 2] >> 2) & 3];
  if (!bitrate || !baseRate) return null;
  const sampleRate = baseRate / { 3: 1, 2: 2, 0: 4 }[version];
  const samples = version === 3 ? 1152 : 576;
  const padding = (bytes[at + 2] >> 1) & 1;
  const mono = bytes[at + 3] >> 6 === 3;
  return {
    bitrate, sampleRate, samples,
    size: Math.floor((samples * 125 * bitrate) / sampleRate) + padding,
    sideInfo: version === 3 ? (mono ? 17 : 32) : (mono ? 9 : 17),
  };
}

async function readMp3(file, start) {
  const bytes = await read(file, start, start + 131072);
  let at = 0;
  let frame = null;
  for (; at < bytes.length - 4; at += 1) {
    frame = parseFrame(bytes, at);
    // Dos cuadros seguidos descartan una coincidencia casual.
    if (frame && (parseFrame(bytes, at + frame.size) || start + at + frame.size >= file.size)) break;
    frame = null;
  }
  if (!frame) return null;

  const tail = file.size >= 128 ? await read(file, file.size - 128, file.size - 125) : [];
  const audioBytes = file.size - start - at - (tail.length && ascii(tail, 0, 3) === 'TAG' ? 128 : 0);
  const xing = at + 4 + frame.sideInfo;
  const name = ascii(bytes, xing, xing + 4);
  let frames = 0;
  if ((name === 'Xing' || name === 'Info') && uint32(bytes, xing + 4) & 1) frames = uint32(bytes, xing + 8);
  else if (ascii(bytes, at + 36, at + 40) === 'VBRI') frames = uint32(bytes, at + 50);

  const duration = frames ? (frames * frame.samples) / frame.sampleRate : (audioBytes * 8) / (frame.bitrate * 1000);
  const average = frames ? Math.round((audioBytes * 8) / duration / 1000) : frame.bitrate;
  const standard = KBPS_MPEG1.find((kbps) => kbps && Math.abs(kbps - average) <= Math.max(2, kbps * 0.02));
  const constant = !frames || name === 'Info' || standard === 320;
  const bitrate = constant ? standard ?? average : average;
  return { ...KINDS.mp3, duration, bitrate, label: constant ? `MP3 ${bitrate}` : 'MP3 VBR' };
}

// ---------- FLAC, Ogg y Opus ----------

function readComments(bytes, start) {
  const view = viewOf(bytes);
  const fields = {};
  let at = start + 4 + view.getUint32(start, true);
  const count = view.getUint32(at, true);
  at += 4;
  for (let i = 0; i < count && at + 4 <= bytes.length; i += 1) {
    const length = view.getUint32(at, true);
    const entry = bytes.subarray(at + 4, at + 4 + length);
    at += 4 + length;
    const split = entry.indexOf(61); // "="
    if (split < 1) continue;
    const key = ascii(entry, 0, split).toUpperCase();
    (fields[key] ??= []).push(utf8(entry.subarray(split + 1)));
  }
  const join = (key) => (fields[key] ?? []).map((value) => value.trim()).filter(Boolean).join(', ');
  return {
    title: join('TITLE'),
    artist: join('ARTIST') || join('ALBUMARTIST'),
    album: join('ALBUM'),
    artwork: pickCover((fields.METADATA_BLOCK_PICTURE ?? []).map((value) => {
      try {
        return readFlacPicture(Uint8Array.from(atob(value), (char) => char.charCodeAt(0)));
      } catch {
        return null;
      }
    })),
  };
}

function readFlacPicture(bytes) {
  const view = viewOf(bytes);
  let at = 8 + view.getUint32(4); // tipo y formato declarado
  at += 4 + view.getUint32(at) + 16; // descripción y medidas
  const image = toImage(bytes.subarray(at + 4, at + 4 + view.getUint32(at)));
  return image && { kind: view.getUint32(0), image };
}

const pickCover = (pictures) => {
  const valid = pictures.filter(Boolean);
  return (valid.find((picture) => picture.kind === 3) ?? valid[0])?.image;
};

function readStreamInfo(bytes) {
  const sampleRate = (bytes[10] << 12) | (bytes[11] << 4) | (bytes[12] >> 4);
  const bits = (((bytes[12] & 1) << 4) | (bytes[13] >> 4)) + 1;
  const samples = (bytes[13] & 15) * 2 ** 32 + uint32(bytes, 14);
  return {
    ...KINDS.flac,
    label: bits > 16 ? `FLAC ${bits}-bit` : 'FLAC',
    duration: sampleRate ? samples / sampleRate : 0,
  };
}

async function readFlac(file, start) {
  let info = {};
  let comments = {};
  const pictures = [];
  let at = start + 4;
  for (let last = false; !last && at < file.size;) {
    const header = await read(file, at, at + 4);
    if (header.length < 4) break;
    last = Boolean(header[0] & 0x80);
    const type = header[0] & 0x7f;
    const size = (header[1] << 16) | (header[2] << 8) | header[3];
    const block = () => read(file, at + 4, at + 4 + size);
    if (type === 0) info = readStreamInfo(await block());
    else if (type === 4) comments = readComments(await block(), 0);
    else if (type === 6) pictures.push(readFlacPicture(await block()));
    at += 4 + size;
  }
  return { ...comments, ...info, artwork: pickCover(pictures) ?? comments.artwork };
}

async function readOgg(file) {
  const packets = [];
  let parts = [];
  let at = 0;
  // Los dos primeros paquetes traen el formato y las etiquetas; pueden ocupar varias páginas.
  while (packets.length < 2 && at < Math.min(file.size, MAX_TAG_BYTES)) {
    const header = await read(file, at, at + 282);
    if (header.length < 27 || ascii(header, 0, 4) !== 'OggS') break;
    const lacing = header.subarray(27, 27 + header[26]);
    const body = at + 27 + header[26];
    const size = lacing.reduce((total, value) => total + value, 0);
    const page = await read(file, body, body + size);
    let from = 0;
    for (const length of lacing) {
      parts.push(page.subarray(from, from + length));
      from += length;
      if (length < 255) {
        packets.push(concat(parts));
        parts = [];
      }
    }
    at = body + size;
  }
  const [first, second] = packets;
  if (!first) return null;

  let info = { ...KINDS.ogg };
  let rate = 0;
  let skip = 0;
  let comments = 0; // dónde empiezan las etiquetas dentro del segundo paquete
  if (ascii(first, 0, 8) === 'OpusHead') {
    info = { ...KINDS.opus };
    rate = 48000; // Opus siempre cuenta el tiempo a 48 kHz
    skip = viewOf(first).getUint16(10, true);
    comments = 8;
  } else if (ascii(first, 1, 7) === 'vorbis') {
    rate = viewOf(first).getUint32(12, true);
    comments = 7;
  } else if (ascii(first, 1, 5) === 'FLAC') {
    info = { ...readStreamInfo(first.subarray(17)), mime: 'audio/ogg' };
    comments = 4;
  }

  // La duración está en la posición que marca la última página.
  if (rate) {
    const tail = await read(file, Math.max(0, file.size - 65536 * 2), file.size);
    for (let i = tail.length - 14; i >= 0; i -= 1) {
      if (tail[i] !== 79 || ascii(tail, i, i + 4) !== 'OggS') continue;
      const view = viewOf(tail);
      const position = view.getUint32(i + 10, true) * 2 ** 32 + view.getUint32(i + 6, true);
      if (position >= 2 ** 63) continue; // página sin posición
      info.duration = Math.max(0, position - skip) / rate;
      break;
    }
  }
  return { ...(comments && second ? readComments(second, comments) : {}), ...info };
}

// ---------- M4A ----------

function childAtoms(bytes, start, end) {
  const atoms = [];
  for (let at = start; at + 8 <= end;) {
    const size = uint32(bytes, at) || end - at;
    if (size < 8 || at + size > end) break;
    atoms.push({ type: ascii(bytes, at + 4, at + 8), start: at + 8, end: at + size });
    at += size;
  }
  return atoms;
}

function findAtoms(bytes, path, start = 0, end = bytes.length) {
  const [type, ...rest] = path;
  const found = childAtoms(bytes, start, end).filter((atom) => atom.type === type);
  return rest.length ? found.flatMap((atom) => findAtoms(bytes, rest, atom.start, atom.end)) : found;
}

const MP4_FIELDS = { '\xa9nam': 'title', '\xa9ART': 'artist', aART: 'albumArtist', '\xa9alb': 'album' };

async function readMp4(file) {
  let moov = null;
  // El índice puede estar al final: se salta de bloque en bloque leyendo solo los encabezados.
  for (let at = 0; at + 8 <= file.size && !moov;) {
    const header = await read(file, at, at + 16);
    let size = uint32(header, 0);
    if (size === 1 && header.length === 16) size = Number(viewOf(header).getBigUint64(8));
    else if (size === 0) size = file.size - at;
    if (size < 8) break;
    if (ascii(header, 4, 8) === 'moov' && size <= MAX_TAG_BYTES) moov = await read(file, at + 8, at + size);
    at += size;
  }
  if (!moov) return { ...KINDS.m4a };

  const result = { ...KINDS.m4a };
  const [movie] = findAtoms(moov, ['mvhd']);
  if (movie) {
    const view = viewOf(moov);
    const wide = moov[movie.start] === 1;
    const scale = view.getUint32(movie.start + (wide ? 20 : 12));
    const length = wide ? Number(view.getBigUint64(movie.start + 24)) : view.getUint32(movie.start + 16);
    result.duration = scale ? length / scale : 0;
  }
  const codecs = findAtoms(moov, ['trak', 'mdia', 'minf', 'stbl', 'stsd'])
    .map((atom) => ascii(moov, atom.start + 12, atom.start + 16));
  if (codecs.includes('alac')) Object.assign(result, { label: 'ALAC', lossless: true });

  const pictures = [];
  for (const meta of findAtoms(moov, ['udta', 'meta'])) {
    // "meta" lleva 4 bytes propios antes de su contenido.
    for (const item of findAtoms(moov, ['ilst'], meta.start + 4, meta.end).flatMap((list) => childAtoms(moov, list.start, list.end))) {
      const values = findAtoms(moov, ['data'], item.start, item.end).map((data) => moov.subarray(data.start + 8, data.end));
      if (MP4_FIELDS[item.type]) result[MP4_FIELDS[item.type]] = values.map(utf8).join(', ');
      else if (item.type === 'covr') pictures.push(...values.map(toImage).filter(Boolean));
    }
  }
  result.artist ||= result.albumArtist;
  result.artwork = pictures[0];
  return result;
}

// ---------- Resultado ----------

async function parse(file) {
  const id3 = await readId3v2(file);
  const start = id3?.end ?? 0;
  const head = await read(file, start, start + 12);
  const magic = ascii(head, 0, 4);
  if (magic === 'fLaC') {
    const flac = await readFlac(file, start);
    for (const key of ['title', 'artist', 'album', 'artwork']) flac[key] ||= id3?.[key];
    return flac;
  }
  if (magic === 'OggS') return readOgg(file);
  if (ascii(head, 4, 8) === 'ftyp') return readMp4(file);
  if (magic === 'RIFF' || magic === 'FORM') return id3;

  const mp3 = await readMp3(file, start);
  const old = mp3 && !(id3?.title && id3.artist && id3.album) ? await readId3v1(file) : null;
  const pick = (key) => id3?.[key] || old?.[key];
  return { ...mp3, title: pick('title'), artist: pick('artist'), album: pick('album'), artwork: id3?.artwork };
}

// "03 - Artista - Título.mp3", "Artista_-_Titulo.flac"
function fromFileName(name) {
  let base = name.replace(/\.[^.]+$/, '');
  if (!base.includes(' ')) base = base.replace(/_/g, ' ');
  // Saca el número de pista sin arruinar títulos como "99 Luftballons".
  base = base.trim().replace(/^(?:\d{1,3}\s*[-.)]\s+|0\d[\s.)_-]+)(?=\S)/, '');
  const [, artist = '', title = base] = /^(.+?)\s+[-–—]\s+(.+)$/.exec(base) ?? [];
  return { artist: artist.trim(), title: title.trim() || name };
}

// Último recurso para saber cuánto dura: que lo diga el navegador.
function askDuration(file) {
  return new Promise((resolve) => {
    const audio = document.createElement('audio');
    const url = URL.createObjectURL(file);
    let timer = 0;
    const finish = () => {
      clearTimeout(timer);
      const { duration } = audio;
      audio.removeAttribute('src');
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(duration) ? duration : 0);
    };
    timer = setTimeout(finish, 4000);
    audio.onloadedmetadata = finish;
    audio.onerror = finish;
    audio.preload = 'metadata';
    audio.src = url;
  });
}

const clean = (value) => (value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim().slice(0, 300);

export async function readTags(file) {
  let found = null;
  try {
    found = await parse(file);
  } catch (error) {
    // Una etiqueta dañada no impide usar el archivo.
    console.warn(`No se pudieron leer las etiquetas de ${file.name}:`, error);
  }
  const extension = /\.([^.]+)$/.exec(file.name)?.[1].toLowerCase() ?? '';
  const kind = found?.mime ? found : KINDS[extension]
    ?? { mime: file.type || 'application/octet-stream', label: extension.toUpperCase() || 'Audio', lossless: false };
  const fallback = fromFileName(file.name);
  const duration = found?.duration || await askDuration(file);
  return {
    title: clean(found?.title) || fallback.title,
    artist: clean(found?.artist) || fallback.artist,
    album: clean(found?.album),
    duration: Math.round(duration * 100) / 100,
    artwork: found?.artwork ?? null,
    format: {
      url: '',
      mime: kind.mime,
      label: kind.label,
      lossless: kind.lossless,
      bitrate: found?.bitrate || (duration ? Math.round((file.size * 8) / duration / 1000) : 0),
      size: file.size,
    },
  };
}
