import type { NormalizedShow } from "../api/types";
import { isNewsSince } from "./catch-up";
import type { FranchiseRelation } from "./franchise";
import { genreFit, type GenreAffinity } from "./genres";
import type { SeedRelation, TasteProfile, TasteSeed } from "./taste-profile";

export type ForYouTab = "all" | "tv" | "anime" | "movie";
export type Bucket = "tv" | "anime" | "movie";

export type CandidateSignals = {
  genres: string[];
  voteAverage: number;
  // null when the provider publishes a score without its vote count.
  voteCount: number | null;
  japaneseAnimation: boolean;
};

export type SourceCandidate = { show: NormalizedShow; signals: CandidateSignals };

export type SeedMeta = {
  title?: string;
  genres: string[];
  voteAverage: number;
  voteCount: number;
  japaneseAnimation: boolean;
};

export type SeedFetch = {
  // Providers describe the seed on its first page only.
  seed: SeedMeta | null;
  // The series a film belongs to, where it has one.
  collectionId?: number;
  candidates: SourceCandidate[];
  hasMore: boolean;
};

export type RecommendationSource = Pick<TasteSeed, "mediaType" | "tmdbId" | "anilistId" | "title">;

export type ForYouFetchers = {
  // What viewers of this title also watch, best match first.
  seedRecommendations(source: RecommendationSource, page: number, signal?: AbortSignal): Promise<SeedFetch>;
  // Every film of a series, in the order they came out.
  movieSeries?(collectionId: number, signal?: AbortSignal): Promise<SourceCandidate[]>;
  trending(mediaType: "tv" | "movie", signal?: AbortSignal): Promise<SourceCandidate[]>;
  // Widely watched, well regarded titles of one kind, most watched first.
  acclaimed(bucket: Bucket, page: number, signal?: AbortSignal): Promise<SourceCandidate[]>;
};

export type ForYouReason =
  | { kind: "seed"; title: string; relation: SeedRelation }
  | { kind: "franchise"; title: string; relation: FranchiseRelation }
  | { kind: "trending" };

/** A title known to belong with one of the viewer's own: its revival, spin-off or film. */
export type FranchiseMatch = {
  candidate: SourceCandidate;
  /** The viewer's title, keyed like a seed, and its name. */
  sourceKey: string;
  title: string;
  relation: FranchiseRelation;
  /** False where they came across it lately. It keeps its reason, but earns no place by it. */
  rested: boolean;
};

export type ForYouItem = {
  key: string;
  show: NormalizedShow;
  bucket: Bucket;
  score: number;
  // How many of the viewer's titles point at this one.
  sources: number;
  reason: ForYouReason | null;
  // It follows from something the viewer only just added, watched or liked.
  news?: boolean;
  genres?: readonly string[];
};

// Something the viewer just told us, and what sort of title it is.
export type Told = { key: string; title: string; relation: SeedRelation; mediaType: TasteSeed["mediaType"]; genres: readonly string[] };

export type ForYouRound = {
  items: ForYouItem[];
  failedSources: number;
  animeRateLimited: boolean;
  done: boolean;
};

export type PickOptions = {
  // Leaves everything else for another time.
  wanted?: (show: NormalizedShow, bucket: Bucket) => boolean;
  // Only what follows from something just added, watched or liked.
  newsOnly?: boolean;
  // Only what belongs with one of the viewer's own titles.
  franchiseOnly?: boolean;
};

export type ForYouSessionOptions = {
  profile: TasteProfile;
  tab: ForYouTab;
  // Goes up with every new page; changes which part of their taste leads.
  turn: number;
  now: number;
  fetchers: ForYouFetchers;
  isTracked: (show: NormalizedShow) => boolean;
  // Joins the other picks and is ranked with them.
  franchise?: readonly FranchiseMatch[];
  // Trailers watched lately, keyed like seeds. The rest of a film's series earns no place by it then.
  seen?: ReadonlySet<string>;
  // Titles the viewer has scrolled past, and how much of its score each keeps (0..1).
  passed?: ReadonlyMap<string, number>;
  // On a refresh: what was just on the page. It waits until nothing else is left.
  held?: ReadonlySet<string>;
  // What the viewer added, watched or liked after this moment is asked about first.
  since?: number;
  // So are these, whatever their date: finishing or favoriting a title does not always carry one.
  news?: ReadonlySet<string>;
  // False while the anime provider is cooling down after a rate limit.
  animeAllowed?: () => boolean;
  seedMeta?: Map<string, SeedMeta>;
  animeTitles?: Map<string, boolean>;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const ROUND_SIZE = 30;
const MIN_ROUND_ITEMS = 12;
const MAX_FETCHES_PER_ROUND = 3;
const MAX_SEED_PAGES = 3;
const MAX_LEADS_PER_SEED = 4;
// Seeds asked per fetch. A title earns its place when several seeds agree on
// it, which needs a wide sample.
const SEED_BUDGET: Record<ForYouTab, { tv: number; movie: number; anime: number; avoid: number }> = {
  all: { tv: 14, movie: 10, anime: 2, avoid: 3 },
  tv: { tv: 20, movie: 0, anime: 0, avoid: 3 },
  movie: { tv: 0, movie: 20, anime: 0, avoid: 3 },
  // The anime provider allows few requests, so anime tracked as TV carries most of this tab.
  anime: { tv: 20, movie: 0, anime: 2, avoid: 0 },
};
// Acclaimed titles checked against the library per fetch, for each kind shown.
const ACCLAIMED_CHECKS: Record<ForYouTab, number> = { all: 6, tv: 16, movie: 16, anime: 16 };
const ACCLAIMED_PAGES_PER_FETCH = 2;
const ACCLAIMED_MAX_PAGE = 12;
const TRENDING_KEY = "trending";
// Of the seeds asked per fetch, how many may be things the viewer just told us.
const NEWS_SHARE = 0.25;
// And of the picks on a page, how many may rest on them. The rest of the page
// stays with the whole library, so one busy evening does not take it over.
const NEWS_PICKS = 0.3;
// The first screen of a new page is where sameness shows. There a title they
// passed over has to be this much better than a new one.
const FIRST_SCREEN = 6;
const PASSED_ON_FIRST_SCREEN = 0.5;
// How many ordinary seeds listing a title first make half the evidence there can be.
const EVIDENCE_SCALE = 1.5;
// Franchise picks in one round of thirty. A long history has a backlog of
// revivals and spin-offs; the rest of it waits for the next rounds.
export const FRANCHISE_PER_ROUND = 2;
// Belonging with a title of theirs counts like this many of their titles
// listing it first. A revival is for whoever watched the show; the original
// behind a spin-off is a fair guess.
const FRANCHISE_SUPPORT: Record<FranchiseRelation, number> = {
  more_seasons: 3,
  revival: 3,
  sequel: 3,
  continuation_movie: 3,
  special_movie: 2,
  spinoff: 2,
  prequel: 2,
  related_movie: 1.5,
  same_series: 2.5,
  original: 1.2,
  remake: 1,
};
// They only just watched or finished what it goes with. That puts it ahead of
// the backlog, or a film watched tonight would wait behind years of revivals.
const FRANCHISE_NEWS = 2;
// Few people have rated a new continuation. Until this many have, the viewer
// knowing what it continues stands in for its reputation.
const FRANCHISE_KNOWN_VOTES = 200;
const FRANCHISE_REPUTATION = 0.6;

// Seed details seen in this app session, and whether each TV title met along
// the way is anime. Tracked anime often turns up in other titles' lists, which
// tells the Anime and TV tabs where a seed belongs before asking for it.
const sessionSeedMeta = new Map<string, SeedMeta>();
const sessionAnimeTitles = new Map<string, boolean>();

type PoolEntry = {
  key: string;
  show: NormalizedShow;
  signals: CandidateSignals;
  bucket: Bucket;
  // Whose lists it is on, and its best place there. Weighed when the title is
  // scored, so what the viewer adds along the way counts from then on.
  listed: Map<string, number>;
  // Its best place among this week's popular titles.
  trending: number | null;
  // Which of the viewer's titles it belongs with.
  franchise?: FranchiseMatch;
  // Films of the viewer's it shares a series with, and how far apart they came out.
  series?: Map<string, number>;
  shown: boolean;
};

type SeedState = {
  seed: TasteSeed;
  weight: number;
  confident: boolean;
  pages: number;
  hasMore: boolean;
  news: boolean;
  collectionId?: number;
  // Its series has been looked up, whatever came of it.
  seriesAsked?: boolean;
};

// Only a film they watched or love speaks for the rest of its series. Not one
// they dropped, and one they merely plan to see says nothing yet.
const speaksForSeries = (seed: TasteSeed | undefined) =>
  seed?.mediaType === "movie" && !seed.dropped && (seed.relation === "watched" || (seed.relation === "favorite" && seed.stage !== "planned"));

function hashString(text: string) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Weighted sample without replacement (exponential clocks).
function sample<T extends { weight: number }>(items: readonly T[], count: number, random: () => number) {
  return items
    .map((item) => ({ item, clock: -Math.log(1 - random()) / Math.max(item.weight, 1e-6) }))
    .sort((a, b) => a.clock - b.clock)
    .slice(0, Math.max(0, count))
    .map(({ item }) => item);
}

// Mostly the strongest evidence, some of the next tier, and a little of the
// long tail so the same favourites do not write every page.
function pickTiered<T extends { weight: number }>(sorted: readonly T[], count: number, random: () => number) {
  if (count <= 0 || sorted.length === 0) return [];
  if (sorted.length <= count) return [...sorted];
  const top = sorted.slice(0, Math.ceil(count * 1.5));
  const middle = sorted.slice(top.length, top.length + count * 5);
  const tail = sorted.slice(top.length + middle.length);
  const fromTop = Math.ceil(count * 0.5);
  const fromMiddle = Math.min(middle.length, Math.round(count * 0.35));
  const fromTail = Math.min(tail.length, count - fromTop - fromMiddle);
  const picked = [
    ...sample(top, fromTop + (count - fromTop - fromMiddle - fromTail), random),
    ...sample(middle, fromMiddle, random),
    ...sample(tail, fromTail, random),
  ];
  return picked.slice(0, count);
}

// What the viewer demonstrably cares about now leads each fetch. An imported
// back catalogue cannot tell a childhood cartoon from a current passion, so
// it only fills what is left and comes to the fore on later pages.
export function pickSeeds<T extends { weight: number; confident: boolean }>(
  sorted: readonly T[],
  count: number,
  random: () => number
) {
  const confident = sorted.filter((item) => item.confident);
  const guessed = sorted.filter((item) => !item.confident);
  const fromGuessed = Math.min(guessed.length, Math.max(count - confident.length, Math.floor(count * 0.2)));
  return [
    ...pickTiered(confident, Math.min(confident.length, count - fromGuessed), random),
    ...pickTiered(guessed, fromGuessed, random),
  ];
}

export function candidateKey(show: NormalizedShow) {
  if (show.mediaType === "anime") {
    if (show.anilistId) return `anilist:anime:${show.anilistId}`;
    if (show.malId) return `jikan:anime:${show.malId}`;
    return `anime:${show.id}`;
  }
  return show.tmdbId ? `tmdb:${show.mediaType}:${show.tmdbId}` : `${show.mediaType}:${show.id}`;
}

function titleKey(show: NormalizedShow) {
  const title = show.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  return title ? `${title}:${show.firstAired?.slice(0, 4) ?? ""}` : null;
}

function bucketOf(show: NormalizedShow, japaneseAnimation: boolean): Bucket {
  if (show.mediaType === "movie") return "movie";
  return show.mediaType === "anime" || japaneseAnimation ? "anime" : "tv";
}

function rankDecay(rank: number) {
  return 1 / (1 + rank / 6);
}

function median(values: number[]) {
  if (values.length === 0) return 1;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

// How good a title is by reputation, and how sure that reputation is. A score
// from a handful of voters is pulled toward an ordinary one, and a title few
// people have rated ranks below an equally loved one that many have.
function reputation(signals: CandidateSignals, movie: boolean, fresh: boolean) {
  if (signals.voteCount === null) {
    return (0.1 + 0.9 * clamp01((signals.voteAverage - 5.8) / 2.4)) * 0.9;
  }
  // New and unreleased titles have had no time to collect votes.
  if (fresh && signals.voteCount < 50) return 0.55;
  const votes = signals.voteCount;
  const prior = movie ? 300 : 150;
  const bayes = (votes * signals.voteAverage + prior * 6.5) / (votes + prior);
  const known = clamp01(Math.log10(1 + votes) / Math.log10(1 + (movie ? 3000 : 800)));
  return (0.1 + 0.9 * clamp01((bayes - 5.8) / 2.4)) * (0.5 + 0.5 * Math.max(0.35, known));
}

export function createForYouSession(options: ForYouSessionOptions) {
  const { profile, tab, turn, now, fetchers, isTracked } = options;
  const seedMeta = options.seedMeta ?? sessionSeedMeta;
  const animeTitles = options.animeTitles ?? sessionAnimeTitles;
  const budget = SEED_BUDGET[tab];
  const seeds = new Map<string, SeedState>();
  for (const seed of profile.seeds) {
    const news = (options.since !== undefined && (seed.at ?? 0) > options.since) || options.news?.has(seed.key) === true;
    seeds.set(seed.key, { seed, weight: seed.weight, confident: seed.confident, pages: 0, hasMore: true, news });
  }
  const avoidQueue = tab === "anime" ? [] : profile.avoid.filter((seed) => seed.mediaType !== "anime" && (tab === "all" || seed.mediaType === tab));
  let avoided = new Map(profile.avoid.map((seed) => [seed.key, seed]));
  const acclaimedPage: Record<Bucket, number> = { tv: 0, anime: 0, movie: 0 };
  const checked = new Set<string>();
  // Weight of TV seeds that turned out to be anime. Anime tracked with the
  // anime provider has other IDs and cannot be matched against these lists.
  let tvAnimeWeight = 0;
  const pool = new Map<string, PoolEntry>();
  const titles = new Map<string, string>();
  // Names of the viewer's own titles, learned from provider lists when the
  // library rows do not carry them.
  const seedTitles = new Map<string, string>();
  const noteSeedTitle = (show: NormalizedShow) => {
    if (show.mediaType === "anime" || !show.tmdbId) return null;
    const key = `${show.mediaType}:${show.tmdbId}`;
    if (seeds.has(key) && show.title) seedTitles.set(key, show.title);
    return key;
  };
  const affinity: GenreAffinity = new Map();
  let affinityTotal = 0;
  const bucketWeight: Record<Bucket, number> = { tv: 0, anime: 0, movie: 0 };
  const shownCount: Record<Bucket, number> = { tv: 0, anime: 0, movie: 0 };
  const fetchedWeights: number[] = [];
  const keeps = (key: string) => options.passed?.get(key) ?? 1;
  const held = options.held ?? new Set<string>();
  let fetchRound = 0;
  let floor = 0;
  let barrenRounds = 0;
  let trendingDone = false;
  let trendingWeight = 0;
  let learned = false;

  const acceptsBucket = (bucket: Bucket) => tab === "all" || tab === bucket;

  const effectiveWeight = (seed: TasteSeed, meta: SeedMeta | undefined) => {
    if (!meta) return seed.weight;
    // Talk and news run for hundreds of episodes without saying much about
    // what else someone would enjoy.
    const topical = meta.genres.includes("talk") || meta.genres.includes("news") ? 0.6 : 1;
    // An undated back-catalogue title is a weaker hint when few people rate it well.
    const regard =
      seed.confident || meta.voteCount < 50 ? 1 : Math.min(1.15, Math.max(0.5, (meta.voteAverage - 5) / 2.5));
    return seed.weight * topical * regard;
  };

  const available = (mediaType: TasteSeed["mediaType"]) => {
    const fresh: SeedState[] = [];
    const deeper: SeedState[] = [];
    for (const state of seeds.values()) {
      if (state.seed.mediaType !== mediaType) continue;
      if (mediaType === "tv" && tab !== "all") {
        // Skip tracked TV titles already known to belong to the other tab.
        const anime = animeTitles.get(state.seed.key);
        if (anime !== undefined && anime !== (tab === "anime")) continue;
      }
      if (state.pages === 0) fresh.push(state);
      else if (state.hasMore && state.pages < MAX_SEED_PAGES) deeper.push(state);
    }
    // Every seed gets a first page before any gets a second.
    if (fresh.length > 0) return learned ? fresh.sort((a, b) => b.seed.weight - a.seed.weight || a.seed.key.localeCompare(b.seed.key)) : fresh;
    return deeper.sort((a, b) => a.pages - b.pages || b.weight - a.weight);
  };

  const planRound = (random: () => number) => {
    const picks: SeedState[] = [];
    for (const mediaType of ["tv", "movie", "anime"] as const) {
      const count = budget[mediaType];
      if (count <= 0) continue;
      if (mediaType === "anime" && options.animeAllowed && !options.animeAllowed()) continue;
      const candidates = available(mediaType);
      if (!candidates.length || candidates[0].pages > 0) {
        picks.push(...candidates.slice(0, count));
        continue;
      }
      // What the viewer just told us goes first, the latest of it before the rest.
      const news = candidates
        .filter((state) => state.news)
        .sort((a, b) => (b.seed.at ?? 0) - (a.seed.at ?? 0))
        .slice(0, Math.ceil(count * NEWS_SHARE));
      const others = news.length ? candidates.filter((state) => !news.includes(state)) : candidates;
      picks.push(...news, ...pickSeeds(others, count - news.length, random));
    }
    return picks;
  };

  const enter = (candidate: SourceCandidate) => {
    const { show, signals } = candidate;
    if (show.mediaType === "tv" && show.tmdbId) animeTitles.set(`tv:${show.tmdbId}`, signals.japaneseAnimation);
    noteSeedTitle(show);
    if (!show.posterUrl) return;
    const bucket = bucketOf(show, signals.japaneseAnimation);
    let key = candidateKey(show);
    // The same anime can arrive from both providers under different IDs.
    const sharedTitle = bucket === "anime" ? titleKey(show) : null;
    if (sharedTitle) {
      const existing = titles.get(sharedTitle);
      if (existing) key = existing;
      else titles.set(sharedTitle, key);
    }
    let entry = pool.get(key);
    if (!entry) {
      entry = { key, show, signals, bucket, listed: new Map(), trending: null, shown: false };
      pool.set(key, entry);
    }
    return entry;
  };

  const addCandidate = (candidate: SourceCandidate, sourceKey: string, rank: number) => {
    const entry = enter(candidate);
    if (!entry) return;
    if (sourceKey === TRENDING_KEY) entry.trending = Math.min(entry.trending ?? rank, rank);
    else entry.listed.set(sourceKey, Math.min(entry.listed.get(sourceKey) ?? rank, rank));
  };

  for (const match of options.franchise ?? []) {
    const entry = enter(match.candidate);
    if (entry) entry.franchise ??= match;
  }

  // Another film of the series can speak for it better: the one they just
  // watched, or else the one that came out closest to it.
  const seriesFit = new Map<string, number>();
  const fileSeries = (state: SeedState, movies: readonly SourceCandidate[]) => {
    const title = state.seed.title || seedMeta.get(state.seed.key)?.title;
    if (!title) return;
    const own = movies.findIndex(({ show }) => show.tmdbId === state.seed.tmdbId);
    movies.forEach((candidate, index) => {
      if (index === own) return;
      const entry = enter(candidate);
      if (!entry) return;
      const distance = Math.abs(index - own) - 1;
      (entry.series ??= new Map()).set(state.seed.key, distance);
      const fit = distance - (state.news ? 1000 : 0);
      // What was verified by hand says more than sharing a series.
      const replaces = !entry.franchise || (entry.franchise.relation === "same_series" && fit < (seriesFit.get(entry.key) ?? Infinity));
      if (!replaces) return;
      seriesFit.set(entry.key, fit);
      entry.franchise = {
        candidate,
        sourceKey: state.seed.key,
        title,
        relation: "same_series",
        rested: !options.seen?.has(`movie:${candidate.show.tmdbId}`),
      };
    });
  };

  // The rest of the series of every film asked about so far, one request per
  // series. Without an answer the picks are what they would have been.
  const askSeries = async (signal?: AbortSignal) => {
    if (!fetchers.movieSeries) return;
    const asking = new Map<number, SeedState[]>();
    for (const state of seeds.values()) {
      if (state.collectionId === undefined || state.seriesAsked || !speaksForSeries(state.seed)) continue;
      state.seriesAsked = true;
      asking.set(state.collectionId, [...(asking.get(state.collectionId) ?? []), state]);
    }
    await Promise.all(
      [...asking].map(async ([collectionId, states]) => {
        const movies = await fetchers.movieSeries!(collectionId, signal).catch(() => []);
        if (!signal?.aborted) for (const state of states) fileSeries(state, movies);
      })
    );
  };

  const fileAnswer = (state: SeedState, result: SeedFetch, countsForGenres = true) => {
    if (result.seed) {
      seedMeta.set(state.seed.key, result.seed);
      if (state.seed.mediaType === "tv") animeTitles.set(state.seed.key, result.seed.japaneseAnimation);
    }
    const meta = seedMeta.get(state.seed.key);
    state.collectionId ??= result.collectionId;
    state.hasMore = result.hasMore;
    state.weight = effectiveWeight(state.seed, meta);
    if (state.pages === 1 && countsForGenres) {
      fetchedWeights.push(Math.sqrt(state.weight));
      for (const genre of meta?.genres ?? []) affinity.set(genre, (affinity.get(genre) ?? 0) + state.weight);
      affinityTotal += state.weight;
      const bucket: Bucket =
        state.seed.mediaType === "movie" ? "movie" : state.seed.mediaType === "anime" || meta?.japaneseAnimation ? "anime" : "tv";
      bucketWeight[bucket] += state.weight;
      if (state.seed.mediaType === "tv" && bucket === "anime") tvAnimeWeight += state.weight;
    }
    const offset = (state.pages - 1) * 20;
    result.candidates.forEach((candidate, rank) => addCandidate(candidate, state.seed.key, offset + rank));
  };

  const fetchSeeds = async (signal?: AbortSignal) => {
    const random = mulberry32(hashString(`${tab}:${turn}:${Math.floor(now / DAY_MS)}:${fetchRound}`));
    const picks = planRound(random);
    const avoided = avoidQueue.splice(0, budget.avoid);
    const wantsTrending = !trendingDone;
    trendingDone = true;
    fetchRound++;
    let failedSources = 0;
    let animeRateLimited = false;
    const failed = (error: unknown, anime: boolean) => {
      if (signal?.aborted) return;
      failedSources++;
      if (anime && (error as { status?: number } | null)?.status === 429) animeRateLimited = true;
    };

    const [positive, negative, trending] = await Promise.all([
      Promise.all(
        picks.map(async (state) => {
          const page = state.pages + 1;
          state.pages = page;
          try {
            return { state, result: await fetchers.seedRecommendations(state.seed, page, signal) };
          } catch (error) {
            state.hasMore = false;
            failed(error, state.seed.mediaType === "anime");
            return null;
          }
        })
      ),
      Promise.all(
        avoided.map(async (seed) => {
          try {
            return { seed, result: await fetchers.seedRecommendations(seed, 1, signal) };
          } catch (error) {
            failed(error, false);
            return null;
          }
        })
      ),
      Promise.all(
        (wantsTrending ? (tab === "movie" ? ["movie"] : tab === "all" ? ["tv", "movie"] : ["tv"]) : []).map(
          async (mediaType) => {
            try {
              return await fetchers.trending(mediaType as "tv" | "movie", signal);
            } catch (error) {
              failed(error, false);
              return [];
            }
          }
        )
      ),
    ]);
    if (signal?.aborted) return { failedSources: 0, animeRateLimited: false, fetched: 0 };

    for (const fetched of positive) if (fetched) fileAnswer(fetched.state, fetched.result);
    for (const fetched of negative) {
      if (!fetched) continue;
      fetched.result.candidates.forEach((candidate, rank) => addCandidate(candidate, fetched.seed.key, rank));
    }
    // Popular this week counts like one modest recommendation: it only
    // surfaces when the title also fits the viewer's taste or their seeds agree.
    if (wantsTrending) trendingWeight = 0.5 * median(fetchedWeights);
    for (const list of trending) list.forEach((candidate, rank) => addCandidate(candidate, TRENDING_KEY, rank / 2));
    const [unchecked] = await Promise.all([checkAcclaimed(signal), askSeries(signal)]);
    failedSources += unchecked;
    return { failedSources, animeRateLimited, fetched: picks.length };
  };

  // Do the people who watch these titles also watch what is in this library?
  // One request per title. Returns the keys that could not be asked about.
  const askAudiences = async (candidates: readonly SourceCandidate[], signal?: AbortSignal) => {
    const failed = new Set<string>();
    await Promise.all(
      candidates.map(async (candidate) => {
        const { show } = candidate;
        let audience: SeedFetch;
        try {
          audience = await fetchers.seedRecommendations({ mediaType: show.mediaType, tmdbId: show.tmdbId }, 1, signal);
        } catch {
          if (!signal?.aborted) failed.add(candidateKey(show));
          return;
        }
        audience.candidates.forEach((watched, rank) => {
          const key = noteSeedTitle(watched.show);
          // Noted whether or not the viewer has it: they may add it later on.
          if (key) addCandidate(candidate, key, rank);
        });
      })
    );
    return failed;
  };

  // The lists above only reach as far as the seeds sampled so far. This asks
  // the opposite question of the titles most people rate highly: do the
  // people who watch them also watch what is in this library? Every tracked
  // title counts as evidence, so a great pick surfaces even when none of the
  // sampled seeds happened to list it, and acclaim alone earns nothing.
  const checkAcclaimed = async (signal?: AbortSignal) => {
    const totalWeight = bucketWeight.tv + bucketWeight.anime + bucketWeight.movie;
    const wanted = (["tv", "anime", "movie"] as const).filter((bucket) => {
      if (!acceptsBucket(bucket) || acclaimedPage[bucket] >= ACCLAIMED_MAX_PAGE) return false;
      const weight = bucket === "anime" ? tvAnimeWeight : bucketWeight[bucket];
      return totalWeight > 0 && weight / totalWeight >= 0.05;
    });
    let failedSources = 0;
    const lists = await Promise.all(
      wanted.map(async (bucket) => {
        const first = acclaimedPage[bucket] + 1;
        acclaimedPage[bucket] += ACCLAIMED_PAGES_PER_FETCH;
        const pages = await Promise.all(
          Array.from({ length: ACCLAIMED_PAGES_PER_FETCH }, async (_, index) => {
            try {
              return await fetchers.acclaimed(bucket, first + index, signal);
            } catch {
              if (!signal?.aborted) failedSources++;
              return [];
            }
          })
        );
        const picked: SourceCandidate[] = [];
        for (const candidate of pages.flat()) {
          const { show, signals } = candidate;
          if (show.mediaType === "tv" && show.tmdbId) animeTitles.set(`tv:${show.tmdbId}`, signals.japaneseAnimation);
          const key = candidateKey(show);
          if (picked.length >= ACCLAIMED_CHECKS[tab] || checked.has(key)) continue;
          // The viewer passed this one over lately. Look further down the list instead.
          if (keeps(key) < 0.5) continue;
          if (bucketOf(show, signals.japaneseAnimation) !== bucket || !show.tmdbId || isTracked(show)) continue;
          checked.add(key);
          picked.push(candidate);
        }
        return picked;
      })
    );
    failedSources += (await askAudiences(lists.flat(), signal)).size;
    return signal?.aborted ? 0 : failedSources;
  };

  // Links name their parent by its TMDB id. Anime tracked with the anime
  // provider is filed under another one, but carries the TMDB id as well.
  const parentIn = <T extends Pick<TasteSeed, "mediaType" | "tmdbId">>(rows: Iterable<T>, sourceKey: string) => {
    const id = Number(sourceKey.slice(sourceKey.indexOf(":") + 1));
    for (const row of rows) if (row.mediaType === "anime" && row.tmdbId === id) return row;
    return undefined;
  };
  // Parents that left the library, or were dropped, while this session ran.
  const gone = new Set<string>();
  const parentOf = (sourceKey: string) => {
    const exact = seeds.get(sourceKey);
    if (exact) return exact;
    const anime = parentIn([...seeds.values()].map(({ seed }) => seed), sourceKey);
    return anime && seeds.get(anime.key);
  };
  const isDropped = (sourceKey: string) => {
    const exact = seeds.get(sourceKey);
    if (exact?.seed.dropped || avoided.has(sourceKey)) return true;
    // A film and an anime series can have the same number. The film itself knows best.
    if (exact && sourceKey.startsWith("movie:")) return false;
    return parentIn(avoided.values(), sourceKey) !== undefined || parentIn([...seeds.values()].map(({ seed }) => seed).filter((seed) => seed.dropped), sourceKey) !== undefined;
  };
  // Looked up for every title scored, so once per change of the library.
  let links = new Map<string, { parent?: SeedState; silent: boolean }>();
  const linkTo = (sourceKey: string) => {
    let link = links.get(sourceKey);
    if (!link) links.set(sourceKey, (link = { parent: parentOf(sourceKey), silent: gone.has(sourceKey) || isDropped(sourceKey) }));
    return link;
  };
  /** The title of theirs this one belongs with, while that still speaks for it. */
  const matchOf = ({ franchise }: PoolEntry) => {
    if (!franchise) return undefined;
    const { parent, silent } = linkTo(franchise.sourceKey);
    if (silent || (franchise.relation === "same_series" && !speaksForSeries(parent?.seed))) return undefined;
    return { match: franchise, parent };
  };

  // What the library says for and against a title, with today's weights.
  const evidenceFor = (entry: PoolEntry, scale: number) => {
    let support = 0;
    let against = 0;
    let sources = 0;
    let lead = "";
    let best = 0;
    const { listed, series } = entry;
    for (const key of series ? new Set([...listed.keys(), ...series.keys()]) : listed.keys()) {
      const state = seeds.get(key);
      const distance = speaksForSeries(state?.seed) ? series?.get(key) : undefined;
      const rank = Math.min(listed.get(key) ?? Infinity, distance ?? Infinity);
      if (rank === Infinity) continue;
      // Dropped, it brings up nothing of its series, not even as a favorite.
      if (state && !(state.seed.dropped && series?.has(key))) {
        const contribution = Math.sqrt(state.weight) * rankDecay(rank);
        support += contribution;
        sources++;
        if (contribution > best) [best, lead] = [contribution, key];
      }
      const dropped = avoided.get(key);
      if (dropped) against += Math.sqrt(dropped.weight) * rankDecay(rank);
    }
    const popular = entry.trending !== null;
    if (popular) support += trendingWeight * rankDecay(entry.trending!);
    const { match, parent } = matchOf(entry) ?? {};
    const franchise = match?.rested === true;
    if (match && franchise) {
      // Finished years ago or yesterday, it is still their show: never less than an ordinary seed.
      support += FRANCHISE_SUPPORT[match.relation] * (parent?.news ? FRANCHISE_NEWS : 1) * Math.max(Math.sqrt(parent?.weight ?? 0), scale / EVIDENCE_SCALE);
      const key = parent?.seed.key ?? match.sourceKey;
      if (!parent || !(listed.has(key) || series?.has(key))) sources++;
      lead = key;
    }
    return { support, against, sources, lead, popular, franchise, match };
  };

  const scoreEntry = (entry: PoolEntry, scale: number, { support, against, sources, popular, franchise }: ReturnType<typeof evidenceFor>) => {
    if (support <= 0) return 0;
    const agreement = 1 + 0.15 * Math.min(4, sources + (popular ? 1 : 0) - 1);
    const year = Number(entry.show.firstAired?.slice(0, 4));
    const released = entry.show.firstAired ? Date.parse(entry.show.firstAired) : NaN;
    const range = entry.show.mediaType === "anime" ? profile.era.anime ?? profile.era.tv : profile.era[entry.show.mediaType];
    // Ease off toward the oldest part of the library, then fall away past it.
    let era = 1;
    if (range && year > 0 && year < range.early) {
      era =
        year >= range.floor
          ? 1 - (0.25 * (range.early - year)) / Math.max(1, range.early - range.floor)
          : 0.75 * Math.exp(-(range.floor - year) / 12);
    }
    const fresh = Number.isFinite(released) && released > now - 90 * DAY_MS;
    const regard = reputation(entry.signals, entry.show.mediaType === "movie", fresh);
    const unproven = franchise && (entry.signals.voteCount ?? 0) < FRANCHISE_KNOWN_VOTES;
    return (
      (support / (support + scale)) *
      agreement *
      (unproven ? Math.max(regard, FRANCHISE_REPUTATION) : regard) *
      (0.6 + 0.4 * genreFit(affinity, affinityTotal, entry.signals.genres)) *
      era *
      (1 - 0.5 * (against / (against + scale))) *
      keeps(entry.key)
    );
  };

  const reasonFor = ({ lead, popular, match }: ReturnType<typeof evidenceFor>): ForYouReason | null => {
    // What it is says more than who else watched it.
    if (match) return { kind: "franchise", title: match.title, relation: match.relation };
    if (!lead) return popular ? { kind: "trending" } : null;
    const state = seeds.get(lead);
    const title = state?.seed.title || seedMeta.get(lead)?.title || seedTitles.get(lead);
    return state && title ? { kind: "seed", title, relation: state.seed.relation } : null;
  };

  // Picks on the page being put together, and how many of them follow from news.
  let onPage = 0;
  let newsOnPage = 0;
  let franchiseOnPage = 0;

  const isNews = (lead: string) => seeds.get(lead)?.news === true;

  const emit = (limit: number, { wanted = () => true, newsOnly = false, franchiseOnly = false }: PickOptions = {}) => {
    const scale = evidenceScale();
    const ranked: { entry: PoolEntry; score: number; lead: string; sources: number; franchise: boolean; reason: ForYouReason | null }[] = [];
    for (const entry of pool.values()) {
      if (entry.shown || !acceptsBucket(entry.bucket) || isTracked(entry.show) || !wanted(entry.show, entry.bucket)) continue;
      const evidence = evidenceFor(entry, scale);
      if ((newsOnly && !isNews(evidence.lead)) || (franchiseOnly && !evidence.franchise)) continue;
      const score = scoreEntry(entry, scale, evidence);
      if (score > 0) ranked.push({ entry, score, lead: evidence.lead || TRENDING_KEY, sources: evidence.sources, franchise: evidence.franchise, reason: reasonFor(evidence) });
    }
    ranked.sort((a, b) => b.score - a.score || a.entry.key.localeCompare(b.entry.key));
    if (ranked.length === 0) return [];
    // The franchise picks alone do not say how good this library's best picks are.
    if (floor === 0 && !franchiseOnly) floor = Math.max(0.02, ranked[0].score * 0.1);

    const buckets = (["tv", "anime", "movie"] as const).filter((bucket) => ranked.some((item) => item.entry.bucket === bucket));
    const totalWeight = buckets.reduce((sum, bucket) => sum + bucketWeight[bucket], 0);
    const target = (bucket: Bucket) =>
      0.5 * (totalWeight > 0 ? bucketWeight[bucket] / totalWeight : 1 / buckets.length) + 0.5 / buckets.length;

    const items: ForYouItem[] = [];
    const leads: string[] = [];
    const leadCount = new Map<string, number>();
    const taken = new Set<string>();
    const placed = () => shownCount.tv + shownCount.anime + shownCount.movie;
    const adjusted = (item: (typeof ranked)[number]) =>
      item.score *
      0.8 ** leads.slice(-6).filter((lead) => lead === item.lead).length *
      (placed() < FIRST_SCREEN && keeps(item.entry.key) < 1 ? PASSED_ON_FIRST_SCREEN : 1);
    // Two things a page keeps to, given up in this order when nothing is left
    // that fits: it does not follow from news alone (a new library is all news),
    // and after a refresh what was just on it waits.
    let givenUp = 0;
    const fitsPage = (item: (typeof ranked)[number]) => {
      if (item.franchise && franchiseOnPage >= FRANCHISE_PER_ROUND) return false;
      if (givenUp < 1 && newsOnPage >= 1 + NEWS_PICKS * onPage && isNews(item.lead)) return false;
      return givenUp > 1 || !held.has(item.entry.key);
    };
    while (items.length < limit) {
      let best: (typeof ranked)[number] | null = null;
      const bestByBucket = new Map<Bucket, (typeof ranked)[number]>();
      for (const item of ranked) {
        if (taken.has(item.entry.key) || (leadCount.get(item.lead) ?? 0) >= MAX_LEADS_PER_SEED) continue;
        if (!fitsPage(item)) continue;
        const value = adjusted(item);
        if (value < floor) continue;
        if (!best || value > adjusted(best)) best = item;
        const leader = bestByBucket.get(item.entry.bucket);
        if (!leader || value > adjusted(leader)) bestByBucket.set(item.entry.bucket, item);
      }
      if (!best) {
        if (givenUp > 1) break;
        givenUp++;
        continue;
      }
      // The strongest pick leads. Once a kind is a whole place short of the
      // viewer's own split between shows, anime and movies it goes next,
      // unless that would put a much weaker pick ahead of a strong one.
      let pick = best;
      if (buckets.length > 1) {
        const shown = placed();
        let widest = 1;
        for (const [bucket, leader] of bestByBucket) {
          const deficit = target(bucket) * (shown + 1) - shownCount[bucket];
          if (deficit >= widest && adjusted(leader) >= 0.45 * adjusted(best)) {
            widest = deficit;
            pick = leader;
          }
        }
      }
      onPage++;
      if (isNews(pick.lead)) newsOnPage++;
      if (pick.franchise) franchiseOnPage++;
      taken.add(pick.entry.key);
      pick.entry.shown = true;
      shownCount[pick.entry.bucket]++;
      leads.push(pick.lead);
      leadCount.set(pick.lead, (leadCount.get(pick.lead) ?? 0) + 1);
      items.push({
        key: pick.entry.key,
        show: pick.entry.show,
        bucket: pick.entry.bucket,
        score: pick.score,
        sources: pick.sources,
        reason: pick.reason,
        news: isNews(pick.lead),
        genres: pick.entry.signals.genres,
      });
    }
    return items;
  };

  // How much evidence counts as a lot. Before any seed has been asked, the
  // seeds a first round would start with stand in for the ones it did.
  const evidenceScale = () =>
    EVIDENCE_SCALE * median(fetchedWeights.length ? fetchedWeights : profile.seeds.slice(0, 26).map((seed) => Math.sqrt(seed.weight)));

  return {
    /**
     * Takes in the library as it is now. What the viewer added, watched or
     * liked since then is asked about first in the next round, and counts
     * straight away for titles that were already found. Returns what is new.
     */
    learn(next: TasteProfile) {
      learned = true;
      const linked = new Set([...pool.values()].flatMap(({ franchise }) => franchise?.sourceKey ?? []));
      const had = new Set([...linked].filter((key) => parentOf(key)));
      const told: string[] = [];
      for (const seed of next.seeds) {
        const state = seeds.get(seed.key);
        if (!state) {
          seeds.set(seed.key, { seed, weight: seed.weight, confident: seed.confident, pages: 0, hasMore: true, news: true });
          told.push(seed.key);
          continue;
        }
        // One more episode of a show is no news. Finishing it, or adding what was only liked, is.
        if (isNewsSince(state.seed, seed)) {
          state.news = true;
          told.push(seed.key);
        }
        state.seed = seed;
        state.confident = seed.confident;
        state.weight = effectiveWeight(seed, seedMeta.get(seed.key));
      }
      const current = new Set(next.seeds.map((seed) => seed.key));
      for (const key of [...seeds.keys()]) if (!current.has(key)) seeds.delete(key);
      avoided = new Map(next.avoid.map((seed) => [seed.key, seed]));
      // Only what was there before can have left: a very large library has
      // parents that never were among the seeds.
      for (const key of linked) {
        if (parentOf(key)) gone.delete(key);
        else if (had.has(key)) gone.add(key);
      }
      links = new Map();
      return told;
    },
    /**
     * Asks what goes with the things the viewer has just told us, or with
     * `only` these of them, the latest first: one request each. For a feed that should react to a like without
     * waiting for a whole round. A few likes say nothing about which genres
     * someone watches, so those are left to the library.
     */
    async askNews(limit: number, only?: readonly string[], signal?: AbortSignal): Promise<Told[]> {
      const news = [...seeds.values()]
        .filter((state) => state.news && state.seed.mediaType !== "anime" && (!only || only.includes(state.seed.key)))
        .sort((a, b) => (b.seed.at ?? 0) - (a.seed.at ?? 0))
        .slice(0, limit);
      await Promise.all(
        news.map(async (state) => {
          if (state.pages > 0) return;
          state.pages = 1;
          try {
            const result = await fetchers.seedRecommendations(state.seed, 1, signal);
            if (!signal?.aborted) fileAnswer(state, result, false);
          } catch {
            // Asked again with the next like or save.
            state.pages = 0;
          }
        })
      );
      await askSeries(signal);
      return news.flatMap(({ seed }) => {
        const meta = seedMeta.get(seed.key);
        const title = seed.title || meta?.title;
        return meta && title ? [{ key: seed.key, title, relation: seed.relation, mediaType: seed.mediaType, genres: meta.genres }] : [];
      });
    },
    /** The best titles found so far that were not offered yet. Costs no request. */
    take(limit: number, options?: PickOptions) {
      onPage = 0;
      newsOnPage = 0;
      // A round may be waiting for its answers. What it has placed so far still counts for it.
      const inRound = franchiseOnPage;
      franchiseOnPage = 0;
      const items = emit(limit, options);
      franchiseOnPage = inRound;
      return items;
    },
    /** How titles that were scored before stand now. Costs no request. */
    rescore(keys: readonly string[]) {
      const scale = evidenceScale();
      const items = new Map<string, Pick<ForYouItem, "score" | "sources" | "reason" | "news">>();
      for (const key of keys) {
        const entry = pool.get(key);
        if (!entry) continue;
        const evidence = evidenceFor(entry, scale);
        items.set(key, {
          score: scoreEntry(entry, scale, evidence),
          sources: evidence.sources,
          reason: reasonFor(evidence),
          news: isNews(evidence.lead),
        });
      }
      return items;
    },
    /**
     * Ranks titles the caller found itself, best fit first, by the same
     * measure as the picks. Works before the first round and gets sharper after
     * it. Titles nobody could be asked about are left out and listed in
     * `failed`; a title with no tie to the library scores 0. What is scored
     * here is the caller's to show, so later rounds do not offer it again.
     */
    async scoreTitles(candidates: readonly SourceCandidate[], signal?: AbortSignal): Promise<{ items: ForYouItem[]; failed: string[] }> {
      const asked = candidates.filter(({ show }) => show.mediaType !== "anime" && show.tmdbId && show.posterUrl);
      const failed = await askAudiences(asked, signal);
      // What belongs with a title of theirs can be judged without asking anyone.
      for (const key of [...failed]) {
        const entry = pool.get(key);
        if (entry && matchOf(entry)?.match.rested) failed.delete(key);
      }
      if (signal?.aborted) return { items: [], failed: [] };
      const scale = evidenceScale();
      const items = asked.flatMap(({ show, signals }): ForYouItem[] => {
        const key = candidateKey(show);
        if (failed.has(key)) return [];
        const bucket = bucketOf(show, signals.japaneseAnimation);
        const shared = bucket === "anime" ? titleKey(show) : null;
        const entry = pool.get(key) ?? (shared ? pool.get(titles.get(shared) ?? "") : undefined);
        if (!entry) return [{ key, show, bucket, score: 0, sources: 0, reason: null, genres: signals.genres }];
        entry.shown = true;
        const evidence = evidenceFor(entry, scale);
        return [
          {
            key,
            show,
            bucket,
            score: scoreEntry(entry, scale, evidence),
            sources: evidence.sources,
            reason: reasonFor(evidence),
            news: isNews(evidence.lead),
            genres: signals.genres,
          },
        ];
      });
      items.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
      return { items, failed: [...failed] };
    },
    async nextRound(signal?: AbortSignal, options?: PickOptions): Promise<ForYouRound> {
      const items: ForYouItem[] = [];
      let failedSources = 0;
      let animeRateLimited = false;
      let exhausted = false;
      onPage = 0;
      newsOnPage = 0;
      franchiseOnPage = 0;
      for (let attempt = 0; attempt < MAX_FETCHES_PER_ROUND; attempt++) {
        const fetched = await fetchSeeds(signal);
        if (signal?.aborted) break;
        failedSources += fetched.failedSources;
        animeRateLimited ||= fetched.animeRateLimited;
        exhausted = fetched.fetched === 0;
        items.push(...emit(ROUND_SIZE - items.length, options));
        if (items.length >= MIN_ROUND_ITEMS || exhausted) break;
      }
      if (!signal?.aborted) barrenRounds = items.length === 0 ? barrenRounds + 1 : 0;
      // Nothing left to ask for and the pool has run dry, or two rounds in a
      // row found nothing worth showing.
      const done = (exhausted && items.length < ROUND_SIZE) || barrenRounds >= 2;
      return { items, failedSources, animeRateLimited, done };
    },
  };
}
