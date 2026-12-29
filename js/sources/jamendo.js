// Jamendo: música independiente. Solo funciona con el client_id gratuito que carga cada usuario.

const API = 'https://api.jamendo.com/v3.0';

async function call(ctx, path, params, clientId) {
  const query = new URLSearchParams({ client_id: clientId, format: 'json', ...params });
  // Jamendo contesta 200 también cuando falla; el resultado real está en headers.status.
  const json = await ctx.get(`${API}${path}/?${query}`, {
    isCacheable: (body) => body?.headers?.status === 'success',
  });
  if (json?.headers?.status === 'success') return json.results ?? [];
  if (json?.headers?.code === 5) throw ctx.error('El client_id de Jamendo no es válido. Revisalo en Ajustes.');
  if (json?.headers?.code === 6) throw ctx.error('Tu client_id de Jamendo llegó al límite de pedidos. Probá más tarde.');
  throw ctx.error('Jamendo rechazó la consulta. Probá de nuevo en un rato.');
}

function toTrack(item) {
  const downloadable = Boolean(item.audiodownload_allowed && item.audiodownload);
  const formats = [];
  // El FLAC viene por el enlace de descarga, así que solo se ofrece si el artista la permite.
  if (downloadable) {
    formats.push({ url: item.audiodownload, mime: 'audio/flac', label: 'FLAC', lossless: true, bitrate: 0, size: 0 });
  }
  if (item.audio) {
    formats.push({ url: item.audio, mime: 'audio/mpeg', label: 'MP3', lossless: false, bitrate: 0, size: 0 });
  }
  return {
    id: `jamendo:${item.id}`,
    source: 'jamendo',
    sourceId: String(item.id),
    title: item.name,
    artist: item.artist_name || '',
    album: item.album_name || '',
    duration: Number(item.duration) || 0,
    artwork: item.image || item.album_image || '',
    downloadable,
    license: item.license_ccurl || '',
    permalink: item.shareurl || '',
    formats,
  };
}

const toAlbum = (item) => ({
  id: `jamendo:album:${item.id}`,
  source: 'jamendo',
  title: item.name,
  artist: item.artist_name || '',
  artwork: item.image || '',
  year: String(item.releasedate || '').slice(0, 4),
  license: item.license_ccurl || '',
  permalink: item.shareurl || '',
});

// mp32 es el MP3 de mejor calidad que ofrece la API para escuchar.
const AUDIO = { audioformat: 'mp32', audiodlformat: 'flac', imagesize: 500, include: 'licenses' };

export async function search(ctx, query, limit, clientId) {
  const [tracks, albums] = await Promise.all([
    call(ctx, '/tracks', { ...AUDIO, search: query, limit }, clientId),
    call(ctx, '/albums', { namesearch: query, limit: Math.min(limit, 10), imagesize: 500 }, clientId).catch(() => []),
  ]);
  return { tracks: tracks.map(toTrack), albums: albums.map(toAlbum) };
}

export async function browse(ctx, tags, limit, clientId) {
  const params = { ...AUDIO, fuzzytags: tags, order: 'popularity_month', limit };
  return { tracks: (await call(ctx, '/tracks', params, clientId)).map(toTrack), albums: [] };
}

export async function getAlbum(ctx, albumId, clientId) {
  const [albums, tracks] = await Promise.all([
    call(ctx, '/albums', { id: albumId, imagesize: 500 }, clientId),
    call(ctx, '/tracks', { ...AUDIO, album_id: albumId, order: 'id', limit: 100 }, clientId),
  ]);
  if (!albums.length) throw ctx.error('Ese disco ya no está disponible en Jamendo.');
  const byPosition = [...tracks].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  return { album: toAlbum(albums[0]), tracks: byPosition.map(toTrack) };
}
