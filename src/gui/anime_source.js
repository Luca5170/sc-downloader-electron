// 18.09.26

const anime = require('../api/anime');
const { console } = require('../util/console');

const HOME_CACHE = 10 * 60 * 1000;
const EPISODES_GROUP = 100;     // Episodes in every tab of the gui

const TYPE_LABELS = { tv: 'Anime', movie: 'Film', ova: 'OVA', ona: 'ONA', special: 'Speciale', tv_short: 'Corto', music: 'Musica' };
const STATUS_LABELS = { ongoing: 'In corso', completed: 'Concluso', upcoming: 'Prossimamente', dropped: 'Interrotto' };

// Genres of the site are in english
const GENRES = {
  Action: 'Azione', Adventure: 'Avventura', Comedy: 'Commedia', Drama: 'Drammatico', Horror: 'Horror',
  Mystery: 'Mistero', Romance: 'Romantico', 'Sci-Fi': 'Fantascienza', Sports: 'Sport', Supernatural: 'Soprannaturale',
  Psychological: 'Psicologico', Music: 'Musica', School: 'Scolastico', Historical: 'Storico', Military: 'Militare',
  Magic: 'Magia', 'Martial Arts': 'Arti marziali', Demons: 'Demoni', Game: 'Giochi', Space: 'Spazio', Police: 'Polizieschi',
  Parody: 'Parodia', Vampire: 'Vampiri', 'Super Power': 'Superpoteri', Kids: 'Bambini', Shounen: 'Shōnen', Shoujo: 'Shōjo',
};

// Rows of the home after the top 10 and the new episodes, the dubbed row shows the dubbed copies
const ROWS = [
  ['airing', 'In corso', { status: 'ongoing', sort_by: 'views' }, null],
  ['top_rated', 'I più votati', { sort_by: 'score' }, null],
  ['dubbed', 'Doppiati in italiano', { language: anime.DUB, sort_by: 'views' }, anime.DUB],
  ['movies', 'Film', { type: 'movie', sort_by: 'views' }, null],
];


// [ format ]
/** Language of the anime shown by the title: the dubbed one, or the original with the subtitles */
function getVariant(record, dubbed) {
  const variants = record.variants || [];
  return variants.find((variant) => (dubbed ? variant.language === anime.DUB : variant.language !== anime.DUB)) || null;
}

/** Titles of the anime: the original if the site has it, the dubbed one if there is */
function getLanguages(record) {
  const variants = record.variants || [];
  const languages = [];
  if (!variants.length || variants.some((variant) => variant.language !== anime.DUB)) languages.push(null);
  if (variants.some((variant) => variant.language === anime.DUB)) languages.push(anime.DUB);
  return languages;
}

/** Anime in the same shape of the titles of streamingcommunity, so the gui shows both */
function formatAnime(record, language = null, reason = null) {
  const dubbed = language === anime.DUB;
  const kind = String(record.type || 'tv').toLowerCase();
  const variant = getVariant(record, dubbed) || {};
  const count = parseInt(variant.episodes_count || record.total_episodes || 0, 10) || 0;
  const single = kind === 'movie' || count === 1;
  const images = record.images || {};
  const slug = record.slug || '';

  const title = {
    id: anime.makeTitleId(record.id, language),
    // The dubbed copy has its own folder, so on the nas it is not mixed with the original
    slug: dubbed && slug ? `${slug}-ita` : slug,
    name: dubbed ? `${anime.getTitleName(record)} (ITA)` : anime.getTitleName(record),
    source: 'anime',
    type: single ? 'movie' : 'tv',
    label: TYPE_LABELS[kind] || kind.toUpperCase(),
    score: record.score ?? null,
    year: record.year ? String(record.year) : null,
    episodes_count: count || null,
    runtime: single ? record.episode_runtime ?? null : null,
    dub: dubbed,
    poster: images.poster || null,
    backdrop: images.banner || images.cover || null,
    logo: images.logo || null,
  };

  if (reason) title.reason = reason;

  return title;
}

/** The language asked if the anime has it, otherwise the one it has */
function formatMany(records, language = null, reason = null) {
  const titles = [];
  for (const record of records) {
    const languages = getLanguages(record);
    if (record.id && languages.length) titles.push(formatAnime(record, languages.includes(language) ? language : languages[0], reason));
  }
  return titles;
}

/** Every language of every anime, like the search of the site that had the copies (ITA) apart */
function formatAll(records) {
  return records.filter((record) => record.id).flatMap((record) => getLanguages(record).map((language) => formatAnime(record, language)));
}

function formatDetail(info, dubbed) {
  const language = dubbed && getLanguages(info).includes(anime.DUB) ? anime.DUB : null;
  const detail = formatAnime(info, language);
  const count = detail.episodes_count || 0;
  const genres = (info.genres || []).map((genre) => (typeof genre === 'string' ? genre : genre?.name));
  const studios = (info.studios || []).map((studio) => studio?.name).filter(Boolean).join(', ');
  const status = getVariant(info, dubbed)?.status || info.default_status;
  const credits = [['Studio', studios], ['Stato', STATUS_LABELS[status] || status], ['Episodi', count ? String(count) : null]];
  const groups = [];

  if (detail.type !== 'movie') {
    for (let start = 1; start <= count; start += EPISODES_GROUP) groups.push({ start, end: Math.min(start + EPISODES_GROUP - 1, count) });
  }

  // The other language of the same anime is the first related one
  const others = getLanguages(info).filter((other) => other !== language).map((other) => formatAnime(info, other));
  const related = (info.related || []).filter((record) => record.id !== info.id);

  return {
    ...detail,
    plot: info.plot ?? null,
    original_name: info.title_ja || info.title || null,
    genres: genres.filter(Boolean).map((genre) => GENRES[genre] || genre),
    credits: credits.filter(([, value]) => value && String(value).trim()).map(([label, value]) => ({ label, value: String(value).trim() })),

    // Long anime have hundreds of episodes, the gui shows them in groups
    groups,
    related: [...others, ...formatMany(related, language)],
  };
}

function formatEpisode(episode) {
  return {
    id: parseInt(episode.id, 10),
    number: String(episode.number),
    name: `Episodio ${episode.number}`,
    plot: null,
    duration: episode.runtime ? Math.round(episode.runtime / 60) : null,
    cover: null,
  };
}


// [ source ]
/** Home, search and titles of animeunity for the gui */
class AnimeSource {
  constructor() {
    this.homeCache = null;
    this.homeTime = 0;
    this.building = null;
  }

  async home() {
    if (this.homeCache && Date.now() - this.homeTime <= HOME_CACHE) return this.homeCache;

    if (!this.building) {
      this.building = this.buildHome().then((home) => {
        this.homeCache = home;
        this.homeTime = Date.now();
        return home;
      }).finally(() => { this.building = null; });
    }

    return this.building;
  }

  async buildHome() {
    // A list that does not load leaves the others
    const result = (promise) => promise.catch((error) => {
      console.log(`Anime home: a list is not available (${error.message})`);
      return null;
    });

    const [page, popular, ...rows] = await Promise.all([
      result(anime.client.getHome()),
      result(anime.client.getArchive({ sort_by: 'views' })),
      ...ROWS.map(([, , filters]) => result(anime.client.getArchive(filters))),
    ]);

    const homePage = page || { featured: [], latest: [] };
    const featured = homePage.featured.filter((record) => record.images?.banner);

    // The new episodes in both languages, an anime only once for every language
    const latest = [];
    const seen = new Set();
    for (const video of homePage.latest) {
      const episode = video.episode || {};
      const record = episode.anime || {};
      const language = video.language === anime.DUB ? anime.DUB : null;
      const key = `${record.id}:${language}`;

      if (record.id && !seen.has(key)) {
        seen.add(key);
        latest.push(...formatMany([record], language, `Nuovo: episodio ${episode.number}`));
      }
    }

    const sliders = [
      { name: 'top10', label: 'Top 10 anime più popolari', titles: formatMany((popular || []).slice(0, 10)) },
      { name: 'latest', label: 'Nuovi episodi', titles: latest },
      ...ROWS.map(([name, label, , language], index) => ({ name, label, titles: formatMany(rows[index] || [], language) })),
    ];

    // The banners show the plot at once, without asking the page of the anime
    const hero = featured.slice(0, 8).filter((record) => getLanguages(record).length)
      .map((record) => ({ ...formatAnime(record, getLanguages(record)[0]), plot: record.plot ?? null }));
    return { hero, sliders: sliders.filter((slider) => slider.titles.length) };
  }

  async search(text) {
    return { results: formatAll(await anime.client.search(text)) };
  }

  async title(titleId) {
    const [, dubbed] = anime.splitTitleId(titleId);
    return formatDetail(await anime.client.getInfo(titleId), dubbed);
  }

  async episodes(titleId, start, end) {
    return { episodes: (await anime.client.getEpisodes(titleId, start, end)).map(formatEpisode) };
  }
}

module.exports = { AnimeSource, formatAnime, formatMany, getLanguages };
