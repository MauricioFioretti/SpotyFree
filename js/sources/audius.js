// Audius: música publicada por los propios artistas. API pública, sin clave.
// Cada función recibe `ctx` (ver index.js): ctx.get(url) devuelve el JSON ya validado.

const API = 'https://api.audius.co/v1';
const SITE = 'https://audius.co';

const endpoint = (path, params = {}) => {
  const query = new URLSearchParams({ ...params, app_name: 'webplayer' });
  return `${API}${path}?${query}`;
};

const listOf = (json) => (Array.isArray(json?.data) ? json.data : json?.data ? [json.data] : []);

function isPlayable(track) {
  return Boolean(track?.id && track.title)
    && !track.is_stream_gated
    && !track.is_unlisted
    && !track.is_delete
    && track.is_streamable !== false
    && track.is_available !== false
    && track.access?.stream !== false;
}

function toTrack(track) {
  return {
    id: `audius:${track.id}`,
    source: 'audius',
    sourceId: track.id,
    title: track.title,
    artist: track.user?.name || track.user?.handle || '',
    album: track.album_backlink?.playlist_name || '',
    duration: track.duration || 0,
    artwork: track.artwork?.['480x480'] || '',
    downloadable: Boolean(track.is_downloadable && !track.is_download_gated),
    license: track.license || '',
    permalink: track.permalink ? SITE + track.permalink : '',
    // Audius convierte todo a MP3 de 320 kbps constantes, sin importar qué subió el artista.
    formats: [{
      url: endpoint(`/tracks/${encodeURIComponent(track.id)}/stream`),
      mime: 'audio/mpeg',
      label: 'MP3 320',
      lossless: false,
      bitrate: 320,
      size: 0,
    }],
  };
}

const toTracks = (json) => listOf(json).filter(isPlayable).map(toTrack);

const isOpenList = (list) => Boolean(list?.id && list.playlist_name)
  && !list.is_private && !list.is_delete && !list.is_stream_gated && list.track_count !== 0;

function toAlbum(list) {
  return {
    id: `audius:album:${list.id}`,
    source: 'audius',
    title: list.playlist_name,
    artist: list.user?.name || '',
    artwork: list.artwork?.['480x480'] || '',
    year: String(list.release_date || list.created_at || '').slice(0, 4),
    license: '',
    permalink: list.permalink ? SITE + list.permalink : '',
  };
}

export async function search(ctx, query, limit) {
  const [tracks, lists] = await Promise.all([
    ctx.get(endpoint('/tracks/search', { query, limit })),
    // Las listas son un extra: si fallan, igual sirven los temas.
    ctx.get(endpoint('/playlists/search', { query, limit: Math.min(limit, 10) })).catch(() => null),
  ]);
  return { tracks: toTracks(tracks), albums: listOf(lists).filter(isOpenList).map(toAlbum) };
}

export async function trending(ctx, { genre = '', time = 'week', limit = 20 } = {}) {
  // Se pide de más porque después se descartan los temas de acceso restringido.
  const params = { time, limit: Math.min(100, limit + 10) };
  if (genre) params.genre = genre;
  return toTracks(await ctx.get(endpoint('/tracks/trending', params))).slice(0, limit);
}

export async function trendingAlbums(ctx, { limit = 20 } = {}) {
  const json = await ctx.get(endpoint('/playlists/trending', { type: 'album', time: 'month', limit }));
  return listOf(json).filter(isOpenList).map(toAlbum);
}

// `genre` es { genre } (género propio de Audius) o { query } (búsqueda por texto).
export async function browse(ctx, { genre, query }, limit) {
  if (genre) return { tracks: await trending(ctx, { genre, time: 'month', limit }), albums: [] };
  return { tracks: toTracks(await ctx.get(endpoint('/tracks/search', { query, limit }))), albums: [] };
}

export async function getAlbum(ctx, listId) {
  const path = `/playlists/${encodeURIComponent(listId)}`;
  const [info, tracks] = await Promise.all([
    ctx.get(endpoint(path)),
    ctx.get(endpoint(`${path}/tracks`)),
  ]);
  const list = listOf(info)[0];
  if (!list) throw ctx.error('Ese disco ya no está disponible en Audius.');
  return { album: toAlbum(list), tracks: toTracks(tracks) };
}

// Enlaces a un tema, un disco, una lista o un artista de audius.co.
export async function importLink(ctx, url) {
  const clean = `${SITE}${url.pathname.replace(/\/+$/, '')}`;
  const found = listOf(await ctx.get(endpoint('/resolve', { url: clean })))[0];

  if (found?.playlist_name) {
    const { tracks } = await getAlbum(ctx, found.id);
    return { title: found.playlist_name, tracks };
  }
  if (found?.title) {
    if (!isPlayable(found)) throw ctx.error('El artista restringió ese tema: no se puede escuchar desde acá.');
    return { title: found.title, tracks: [toTrack(found)] };
  }
  if (found?.handle) {
    const path = `/users/${encodeURIComponent(found.id)}/tracks`;
    return { title: found.name || found.handle, tracks: toTracks(await ctx.get(endpoint(path, { limit: 50 }))) };
  }
  throw ctx.error('No encontramos ese enlace en Audius.');
}
