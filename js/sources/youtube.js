// YouTube, solo por vías oficiales: oEmbed para enlaces sueltos y Data API v3 para buscar.
// Acá no se obtiene audio: los temas salen sin formatos y suenan en el reproductor de YouTube.

const API = 'https://www.googleapis.com/youtube/v3';
const SITE = 'https://www.youtube.com';
const MAX_LIST = 200;

// Mezclas automáticas y listas personales: la API no las entrega.
const PRIVATE_LIST = /^(RD|UL|LL|LM|WL)/;

function parseDuration(iso = '') {
  const [, days, hours, minutes, seconds] = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso) ?? [];
  return (days ?? 0) * 86400 + (hours ?? 0) * 3600 + (minutes ?? 0) * 60 + Number(seconds ?? 0);
}

function toTrack(videoId, title = '', channel = '', duration = 0) {
  return {
    id: `youtube:${videoId}`,
    source: 'youtube',
    sourceId: videoId,
    title,
    artist: channel.replace(/ - (Topic|Tema)$/, ''),
    album: '',
    duration,
    artwork: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    downloadable: false,
    license: '',
    permalink: `${SITE}/watch?v=${videoId}`,
    formats: [],
  };
}

// -> { videoId, listId } o null si el enlace no es de YouTube.
export function parseLink(url) {
  const host = url.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
  const [first = '', second = ''] = url.pathname.split('/').filter(Boolean);
  let videoId;
  if (host === 'youtu.be') videoId = first;
  else if (host !== 'youtube.com' && host !== 'youtube-nocookie.com') return null;
  else if (['shorts', 'embed', 'live', 'v'].includes(first)) videoId = second;
  else videoId = url.searchParams.get('v');

  const listId = url.searchParams.get('list') ?? '';
  return {
    // "videoseries" mide lo mismo que un identificador, pero es una lista incrustada.
    videoId: /^[\w-]{11}$/.test(videoId ?? '') && videoId !== 'videoseries' ? videoId : '',
    listId: /^[\w-]{2,80}$/.test(listId) ? listId : '',
  };
}

function apiMessage(error) {
  const details = error.body?.error ?? {};
  const text = JSON.stringify(details);
  if (/quotaExceeded|dailyLimitExceeded|rateLimitExceeded/.test(text)) {
    return 'Tu clave de YouTube agotó las búsquedas de hoy. Mañana vuelve a funcionar.';
  }
  if (/REFERRER_BLOCKED|ipRefererBlocked/.test(text)) {
    return 'Tu clave de YouTube no permite usarla desde este sitio. Revisá sus restricciones en Google Cloud.';
  }
  if (/accessNotConfigured|SERVICE_DISABLED|SERVICE_BLOCKED/.test(text)) {
    return 'Falta habilitar "YouTube Data API v3" en el proyecto de tu clave.';
  }
  if (/API_KEY_INVALID|keyInvalid|keyExpired|API key (not valid|expired)/i.test(text)) {
    return 'La clave de YouTube no es válida. Revisala en Ajustes.';
  }
  if (error.status === 404) return 'Esa lista de YouTube no existe o es privada.';
  return '';
}

async function call(ctx, path, params) {
  try {
    // Google controla el sitio de origen cuando la clave está restringida, así que acá sí se envía.
    return await ctx.get(`${API}/${path}?${new URLSearchParams(params)}`, { sendReferrer: true });
  } catch (error) {
    const message = error.status && apiMessage(error);
    throw message ? ctx.error(message) : error;
  }
}

// Duraciones, y de paso cuáles se pueden incrustar. La API acepta hasta 50 videos por pedido.
async function readDetails(ctx, ids, key) {
  const groups = [];
  for (let i = 0; i < ids.length; i += 50) groups.push(ids.slice(i, i + 50));
  const pages = await Promise.all(groups.map((group) => call(ctx, 'videos', {
    part: 'snippet,contentDetails,status',
    fields: 'items(id,snippet(title,channelTitle),contentDetails/duration,status/embeddable)',
    id: group.join(','),
    maxResults: 50,
    key,
  })));
  return new Map(pages.flatMap((page) => page.items ?? []).map((item) => [item.id, item]));
}

const fromDetails = (item) => toTrack(
  item.id, item.snippet?.title, item.snippet?.channelTitle, parseDuration(item.contentDetails?.duration),
);

export async function search(ctx, query, limit, key) {
  const found = await call(ctx, 'search', {
    part: 'snippet',
    fields: 'items(id/videoId,snippet(title,channelTitle))',
    type: 'video',
    videoEmbeddable: 'true',
    videoCategoryId: '10', // música
    maxResults: Math.min(50, limit),
    q: query,
    key,
  });
  const items = (found.items ?? []).filter((item) => item.id?.videoId);
  // Si fallan las duraciones, los resultados sirven igual.
  const details = await readDetails(ctx, items.map((item) => item.id.videoId), key).catch(() => new Map());
  const tracks = items.map(({ id, snippet }) => toTrack(
    id.videoId, snippet?.title, snippet?.channelTitle,
    parseDuration(details.get(id.videoId)?.contentDetails?.duration),
  ));
  return { tracks, albums: [] };
}

async function importVideo(ctx, videoId) {
  const target = encodeURIComponent(`${SITE}/watch?v=${videoId}`);
  try {
    const info = await ctx.get(`${SITE}/oembed?format=json&url=${target}`);
    const track = toTrack(videoId, info.title, info.author_name);
    return { title: track.title, tracks: [track] };
  } catch (error) {
    if (error.status === 401) throw ctx.error('El dueño de ese video no permite reproducirlo fuera de YouTube.');
    if (error.status === 403) throw ctx.error('Ese video es privado.');
    if (error.status === 400 || error.status === 404) throw ctx.error('Ese video no existe o fue borrado.');
    throw error;
  }
}

async function importList(ctx, listId, key) {
  const info = await call(ctx, 'playlists', { part: 'snippet', fields: 'items/snippet/title', id: listId, key });
  const ids = [];
  let pageToken = '';
  do {
    const page = await call(ctx, 'playlistItems', {
      part: 'contentDetails',
      fields: 'nextPageToken,items/contentDetails/videoId',
      playlistId: listId,
      maxResults: 50,
      key,
      ...(pageToken && { pageToken }),
    });
    ids.push(...(page.items ?? []).map((item) => item.contentDetails?.videoId).filter(Boolean));
    pageToken = page.nextPageToken;
  } while (pageToken && ids.length < MAX_LIST);

  // Los borrados y privados no vuelven en los detalles, así que quedan afuera solos.
  const details = await readDetails(ctx, ids.slice(0, MAX_LIST), key);
  const tracks = ids.map((id) => details.get(id)).filter((item) => item && item.status?.embeddable !== false);
  return { title: info.items?.[0]?.snippet?.title || 'Lista de YouTube', tracks: tracks.map(fromDetails) };
}

export async function importLink(ctx, { videoId, listId }, key) {
  if (listId && key && !PRIVATE_LIST.test(listId)) return importList(ctx, listId, key);
  if (videoId) return importVideo(ctx, videoId);
  if (!listId) throw ctx.error('Ese enlace de YouTube no lleva a un video ni a una lista.');
  if (PRIVATE_LIST.test(listId)) throw ctx.error('Esa lista es personal o automática y YouTube no la comparte.');
  throw ctx.error('Para importar una lista de YouTube hace falta cargar tu clave gratuita en Ajustes. Sin clave se puede agregar cada video por separado.');
}
