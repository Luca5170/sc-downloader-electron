// 18.09.26

const http = require('../util/http');
const { getHeaders } = require('../util/headers');
const { console } = require('../util/console');
const { HttpError, RequestError, step } = require('../util/errors');
const { downloadM3u8 } = require('../lib/downloader');
const { finalize } = require('../lib/nas');
const paths = require('../paths');
const vixcloud = require('./vixcloud');

// The site changes address from time to time, the old ones send to the new one
const DOMAINS = ['https://animeunity.cx', 'https://www.animeunity.co', 'https://www.animeunity.to', 'https://www.animeunity.it'];
const ARCHIVE_PAGES = 3;        // The archive gives 30 anime for every page

// Every episode has a video for every language: the dubbed one is shown in the gui as a title of its own,
// with the id of the anime moved by this offset, like the copies (ITA) that the site had before
const DUB = 'ita';
const DUB_ID = 10000000;
const SUB_LANGUAGES = ['jpn', 'chn', 'kor', 'eng'];


function makeTitleId(animeId, language = null) {
  return parseInt(animeId, 10) + (language === DUB ? DUB_ID : 0);
}

/** Id of the anime on the site and if it is the dubbed one */
function splitTitleId(titleId) {
  const id = parseInt(titleId, 10);
  return id >= DUB_ID ? [id - DUB_ID, true] : [id, false];
}

/** Video of the episode in the language of the title, the original one has the italian subtitles */
function pickVideo(videos, dubbed) {
  // The site hides some videos (cyberpunk edgerunners has only the last episode visible) but their player works,
  // so the visible ones come first and the hidden ones are kept
  const visible = [...(videos || [])].sort((a, b) => Boolean(a.is_hidden) - Boolean(b.is_hidden));

  if (dubbed) return visible.find((video) => video.language === DUB) || null;

  for (const language of SUB_LANGUAGES) {
    const video = visible.find((item) => item.language === language);
    if (video) return video;
  }

  return visible.find((video) => video.language !== DUB) || null;
}

function decodeEntities(text) {
  const named = { quot: '"', amp: '&', lt: '<', gt: '>', apos: "'" };
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code) => {
    if (code[0] === '#') return String.fromCodePoint(code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10));
    return named[code.toLowerCase()] ?? entity;
  });
}


/** Session with the site, a laravel app with inertia: the pages have their data inside, the rest is under /api */
class AnimeUnity {
  constructor() {
    this.session = null;
    this.baseUrl = DOMAINS[0];
    this.opening = null;
  }

  /** The address that answers last time first, then the others, following where they send */
  open() {
    if (!this.opening) {
      this.opening = this.connect().finally(() => { this.opening = null; });
    }
    return this.opening;
  }

  async connect() {
    let lastError = null;

    for (const baseUrl of new Set([this.baseUrl, ...DOMAINS])) {
      const session = new http.Session({ 'user-agent': getHeaders() });
      let response;

      try {
        response = (await http.get(baseUrl, { session, timeout: 15 })).raiseForStatus();
      } catch (error) {
        if (!(error instanceof RequestError || error instanceof HttpError)) throw error;
        lastError = error;
        continue;
      }

      this.baseUrl = new URL(response.url).origin;
      session.headers.referer = `${this.baseUrl}/`;
      session.headers['x-xsrf-token'] = decodeURIComponent(session.cookies.get('XSRF-TOKEN') || '');
      this.session = session;
      return;
    }

    throw lastError;
  }

  async request(method, path, options = {}) {
    if (!this.session) await this.open();
    let response = null;

    try {
      response = await http.request(method, `${this.baseUrl}${path}`, { ...options, session: this.session });
    } catch (error) {
      // The address may be gone while the program is open, the others are tried
      if (!(error instanceof RequestError)) throw error;
    }

    // Laravel answers 419 when the token of the session is expired
    if (!response || [401, 419].includes(response.status)) {
      await this.open();
      response = await http.request(method, `${this.baseUrl}${path}`, { ...options, session: this.session });
    }

    return response.raiseForStatus();
  }

  /** Json of the api, the lists like genres go as genres[]=1&genres[]=2 */
  async api(path, params = {}) {
    const pairs = [];
    for (const [key, value] of Object.entries(params)) {
      if (Array.isArray(value)) value.forEach((item) => pairs.push([key, item]));
      else pairs.push([key, value]);
    }

    return (await this.request('GET', `/api${path}`, { params: pairs, headers: { accept: 'application/json' } })).json();
  }

  /** Data of a page of the site, inertia puts it in the attribute data-page */
  async page(path) {
    const found = /data-page="([^"]*)"/.exec((await this.request('GET', path)).text);
    if (!found) throw new Error(`La pagina ${path} di AnimeUnity non ha più i dati, forse il sito è cambiato`);

    return JSON.parse(decodeEntities(found[1])).props || {};
  }

  /** Featured anime and last episodes */
  async getHome() {
    const props = await this.page('/');
    return {
      featured: props.carouselAnimes || [],
      latest: props.latestEpisodes?.data || [],
    };
  }

  /** Anime of the archive, filters: query, type, status, language, sort_by, genres[] */
  async getArchive(filters = {}, pages = 1) {
    const records = [];

    for (let number = 1; number <= pages; number++) {
      const data = await this.api('/archive', { page: number, ...filters });
      records.push(...(data.data || []));
      if (number >= (data.last_page || 1)) break;
    }

    return records;
  }

  async search(title) {
    return this.getArchive({ query: title }, ARCHIVE_PAGES);
  }

  /** Anime with its related ones, the site sends to the right slug */
  async getInfo(titleId) {
    const [animeId] = splitTitleId(titleId);
    const props = await this.page(`/anime/${animeId}-a`);
    return { ...(props.anime || {}), related: props.relatedAnimes || [] };
  }

  /** Episodes from number start to end with the video in the language of the title, the id is the one of the video */
  async getEpisodes(titleId, start, end) {
    const [animeId, dubbed] = splitTitleId(titleId);
    const episodes = [];
    let first = start;

    while (first <= end) {
      const data = await this.api(`/anime/${animeId}/episodes`, { start: first });
      const page = data.episodes || [];

      for (const episode of page) {
        const number = episode.seq_number_start || 0;
        const video = pickVideo(episode.videos, dubbed);
        if (video && number >= start && number <= end) episodes.push({ id: parseInt(video.id, 10), number: String(episode.number), runtime: video.runtime ?? null });
      }

      // The site gives a tab of episodes for every request
      const last = Math.max(0, ...page.map((episode) => episode.seq_number_end || 0));
      if (last < first) break;
      first = last + 1;
    }

    return episodes;
  }

  async getEmbedUrl(titleId, videoId) {
    const [animeId] = splitTitleId(titleId);
    const embedUrl = (await this.page(`/anime/${animeId}-a/${videoId}`)).embedUrl;
    if (!embedUrl) throw new Error('AnimeUnity non ha il player di questo episodio');
    return embedUrl;
  }
}

const client = new AnimeUnity();


/** Italian title if the site has it, then the english one used by the site */
function getTitleName(anime) {
  return anime.title_it || anime.title || anime.title_ja || anime.slug;
}

/** Script of the vixcloud player with the parameters of the video */
function getPlayerScript(embedUrl) {
  return vixcloud.getPlayerScript(embedUrl, `${client.baseUrl}/`);
}

async function dwEpisode(animeId, slug, episodeId, episodeNumber, progressCallback = null, media = null) {
  console.print(`Download anime: ${slug} => episode ${episodeNumber}`);

  // Same vixcloud player of streamingcommunity
  const embedUrl = await step("Ricerca dell'episodio su AnimeUnity", () => client.getEmbedUrl(animeId, episodeId));
  const player = await step('Lettura del player', async () => vixcloud.readPlayer(await getPlayerScript(embedUrl)));

  const mp4Path = paths.videos('anime', slug, `${slug}_E${episodeNumber}.mp4`);

  if (player.audioUrl) console.print('Use m3u8 audio => True');

  // Animeunity burns the italian subtitles into the video, there is no subtitle track to look for
  console.print('Subtitles => already in the video');
  await downloadM3u8({ m3u8Index: player.videoUrl, m3u8Audio: player.audioUrl, key: player.key, outputFilename: mp4Path, progressCallback });

  // Rename the file and move it to the nas if it is enabled
  return step('Salvataggio del file', () => finalize(mp4Path, media, progressCallback));
}

module.exports = { client, AnimeUnity, getTitleName, getPlayerScript, dwEpisode, DOMAINS, DUB, DUB_ID, makeTitleId, splitTitleId, pickVideo };
