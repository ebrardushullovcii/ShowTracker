import type { NormalizedShow } from "../api/types";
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
  candidates: SourceCandidate[];
  hasMore: boolean;
};

export type RecommendationSource = Pick<TasteSeed, "mediaType" | "tmdbId" | "anilistId" | "title">;

export type ForYouFetchers = {
  // What viewers of this title also watch, best match first.
  seedRecommendations(source: RecommendationSource, page: number, signal?: AbortSignal): Promise<SeedFetch>;
  trending(mediaType: "tv" | "movie", signal?: AbortSignal): Promise<SourceCandidate[]>;
  // Widely watched, well regarded titles of one kind, most watched first.
  acclaimed(bucket: Bucket, page: number, signal?: AbortSignal): Promise<SourceCandidate[]>;
};

export type ForYouReason =
  | { kind: "seed"; title: string; relation: SeedRelation }
  | { kind: "trending" };

export type ForYouItem = {
  key: string;
  show: NormalizedShow;
  bucket: Bucket;
  score: number;
  // How many of the viewer's titles point at this one.
  sources: number;
  reason: ForYouReason | null;
};

export type ForYouRound = {
  items: ForYouItem[];
  failedSources: number;
  animeRateLimited: boolean;
  done: boolean;
};

export type ForYouSessionOptions = {
  profile: TasteProfile;
  tab: ForYouTab;
  // Bumped by the viewer's refresh; changes which part of their taste leads.
  turn: number;
  now: number;
  fetchers: ForYouFetchers;
  isTracked: (show: NormalizedShow) => boolean;
  // Keys of recently displayed batches, oldest first.
  recentlyShown?: readonly (readonly string[])[];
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
  support: Map<string, number>;
  avoid: number;
  shown: boolean;
};

type SeedState = { seed: TasteSeed; weight: number; confident: boolean; pages: number; hasMore: boolean };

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
    seeds.set(seed.key, { seed, weight: seed.weight, confident: seed.confident, pages: 0, hasMore: true });
  }
  const avoidQueue = tab === "anime" ? [] : profile.avoid.filter((seed) => seed.mediaType !== "anime" && (tab === "all" || seed.mediaType === tab));
  const avoided = new Map(profile.avoid.map((seed) => [seed.key, seed]));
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
  const seenFactor = new Map<string, number>();
  const batches = options.recentlyShown ?? [];
  batches.forEach((batch, index) => {
    const age = batches.length - 1 - index;
    // Among titles shown before, the ones seen longest ago return first.
    for (const key of batch) seenFactor.set(key, age === 0 ? 0.25 : age === 1 ? 0.4 : 0.6);
  });
  let fetchRound = 0;
  let floor = 0;
  let barrenRounds = 0;
  let trendingDone = false;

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
    return fresh.length > 0 ? fresh : deeper.sort((a, b) => a.pages - b.pages || b.weight - a.weight);
  };

  const planRound = (random: () => number) => {
    const picks: SeedState[] = [];
    for (const mediaType of ["tv", "movie", "anime"] as const) {
      const count = budget[mediaType];
      if (count <= 0) continue;
      if (mediaType === "anime" && options.animeAllowed && !options.animeAllowed()) continue;
      const candidates = available(mediaType);
      const fresh = candidates.length > 0 && candidates[0].pages === 0;
      picks.push(...(fresh ? pickSeeds(candidates, count, random) : candidates.slice(0, count)));
    }
    return picks;
  };

  const addCandidate = (candidate: SourceCandidate, sourceKey: string, contribution: number, negative: boolean) => {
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
      entry = { key, show, signals, bucket, support: new Map(), avoid: 0, shown: false };
      pool.set(key, entry);
    }
    if (negative) entry.avoid += contribution;
    else entry.support.set(sourceKey, Math.max(entry.support.get(sourceKey) ?? 0, contribution));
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

    for (const fetched of positive) {
      if (!fetched) continue;
      const { state, result } = fetched;
      if (result.seed) {
        seedMeta.set(state.seed.key, result.seed);
        if (state.seed.mediaType === "tv") animeTitles.set(state.seed.key, result.seed.japaneseAnimation);
      }
      const meta = seedMeta.get(state.seed.key);
      state.hasMore = result.hasMore;
      state.weight = effectiveWeight(state.seed, meta);
      if (state.pages === 1) {
        fetchedWeights.push(Math.sqrt(state.weight));
        for (const genre of meta?.genres ?? []) affinity.set(genre, (affinity.get(genre) ?? 0) + state.weight);
        affinityTotal += state.weight;
        const bucket: Bucket =
          state.seed.mediaType === "movie" ? "movie" : state.seed.mediaType === "anime" || meta?.japaneseAnimation ? "anime" : "tv";
        bucketWeight[bucket] += state.weight;
        if (state.seed.mediaType === "tv" && bucket === "anime") tvAnimeWeight += state.weight;
      }
      const offset = (state.pages - 1) * 20;
      result.candidates.forEach((candidate, rank) =>
        addCandidate(candidate, state.seed.key, Math.sqrt(state.weight) * rankDecay(offset + rank), false)
      );
    }
    for (const fetched of negative) {
      if (!fetched) continue;
      fetched.result.candidates.forEach((candidate, rank) =>
        addCandidate(candidate, fetched.seed.key, Math.sqrt(fetched.seed.weight) * rankDecay(rank), true)
      );
    }
    // Popular this week counts like one modest recommendation: it only
    // surfaces when the title also fits the viewer's taste or their seeds agree.
    const trendingWeight = 0.5 * median(fetchedWeights);
    for (const list of trending) {
      list.forEach((candidate, rank) => addCandidate(candidate, TRENDING_KEY, trendingWeight * rankDecay(rank / 2), false));
    }
    failedSources += await checkAcclaimed(signal);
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
          if (!key) return;
          const state = seeds.get(key);
          if (state) addCandidate(candidate, key, Math.sqrt(state.weight) * rankDecay(rank), false);
          const dropped = avoided.get(key);
          if (dropped) addCandidate(candidate, key, Math.sqrt(dropped.weight) * rankDecay(rank), true);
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

  const scoreEntry = (entry: PoolEntry, scale: number) => {
    let support = 0;
    for (const contribution of entry.support.values()) support += contribution;
    if (support <= 0) return 0;
    const agreement = 1 + 0.15 * Math.min(4, entry.support.size - 1);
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
    return (
      (support / (support + scale)) *
      agreement *
      reputation(entry.signals, entry.show.mediaType === "movie", fresh) *
      (0.6 + 0.4 * genreFit(affinity, affinityTotal, entry.signals.genres)) *
      era *
      (1 - 0.5 * (entry.avoid / (entry.avoid + scale))) *
      (seenFactor.get(entry.key) ?? 1)
    );
  };

  const reasonFor = (entry: PoolEntry): { reason: ForYouReason | null; lead: string } => {
    let lead = "";
    let best = 0;
    for (const [key, contribution] of entry.support) {
      if (key !== TRENDING_KEY && contribution > best) {
        best = contribution;
        lead = key;
      }
    }
    if (!lead) return { reason: entry.support.has(TRENDING_KEY) ? { kind: "trending" } : null, lead: TRENDING_KEY };
    const state = seeds.get(lead);
    const title = state?.seed.title || seedMeta.get(lead)?.title || seedTitles.get(lead);
    return { reason: state && title ? { kind: "seed", title, relation: state.seed.relation } : null, lead };
  };

  const emit = (limit: number) => {
    const scale = evidenceScale();
    const ranked: { entry: PoolEntry; score: number; lead: string; reason: ForYouReason | null }[] = [];
    for (const entry of pool.values()) {
      if (entry.shown || !acceptsBucket(entry.bucket) || isTracked(entry.show)) continue;
      const score = scoreEntry(entry, scale);
      if (score > 0) ranked.push({ entry, score, ...reasonFor(entry) });
    }
    ranked.sort((a, b) => b.score - a.score || a.entry.key.localeCompare(b.entry.key));
    if (ranked.length === 0) return [];
    if (floor === 0) floor = Math.max(0.02, ranked[0].score * 0.1);

    const buckets = (["tv", "anime", "movie"] as const).filter((bucket) => ranked.some((item) => item.entry.bucket === bucket));
    const totalWeight = buckets.reduce((sum, bucket) => sum + bucketWeight[bucket], 0);
    const target = (bucket: Bucket) =>
      0.5 * (totalWeight > 0 ? bucketWeight[bucket] / totalWeight : 1 / buckets.length) + 0.5 / buckets.length;

    const items: ForYouItem[] = [];
    const leads: string[] = [];
    const leadCount = new Map<string, number>();
    const taken = new Set<string>();
    const adjusted = (item: (typeof ranked)[number]) =>
      item.score * 0.8 ** leads.slice(-6).filter((lead) => lead === item.lead).length;
    // After a refresh, titles from recent pages wait until nothing new is left.
    let repeats = false;
    while (items.length < limit) {
      let best: (typeof ranked)[number] | null = null;
      const bestByBucket = new Map<Bucket, (typeof ranked)[number]>();
      for (const item of ranked) {
        if (taken.has(item.entry.key) || (leadCount.get(item.lead) ?? 0) >= MAX_LEADS_PER_SEED) continue;
        if (!repeats && seenFactor.has(item.entry.key)) continue;
        const value = adjusted(item);
        if (value < floor) continue;
        if (!best || value > adjusted(best)) best = item;
        const leader = bestByBucket.get(item.entry.bucket);
        if (!leader || value > adjusted(leader)) bestByBucket.set(item.entry.bucket, item);
      }
      if (!best) {
        if (repeats || seenFactor.size === 0) break;
        repeats = true;
        continue;
      }
      // The strongest pick leads. Once a kind is a whole place short of the
      // viewer's own split between shows, anime and movies it goes next,
      // unless that would put a much weaker pick ahead of a strong one.
      let pick = best;
      if (buckets.length > 1) {
        const shown = shownCount.tv + shownCount.anime + shownCount.movie;
        let widest = 1;
        for (const [bucket, leader] of bestByBucket) {
          const deficit = target(bucket) * (shown + 1) - shownCount[bucket];
          if (deficit >= widest && adjusted(leader) >= 0.45 * adjusted(best)) {
            widest = deficit;
            pick = leader;
          }
        }
      }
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
        sources: pick.entry.support.size - (pick.entry.support.has(TRENDING_KEY) ? 1 : 0),
        reason: pick.reason,
      });
    }
    return items;
  };

  // How much evidence counts as a lot. Before any seed has been asked, the
  // seeds a first round would start with stand in for the ones it did.
  const evidenceScale = () =>
    1.5 * median(fetchedWeights.length ? fetchedWeights : profile.seeds.slice(0, 26).map((seed) => Math.sqrt(seed.weight)));

  return {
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
      if (signal?.aborted) return { items: [], failed: [] };
      const scale = evidenceScale();
      const items = asked.flatMap(({ show, signals }): ForYouItem[] => {
        const key = candidateKey(show);
        if (failed.has(key)) return [];
        const bucket = bucketOf(show, signals.japaneseAnimation);
        const shared = bucket === "anime" ? titleKey(show) : null;
        const entry = pool.get(key) ?? (shared ? pool.get(titles.get(shared) ?? "") : undefined);
        if (!entry) return [{ key, show, bucket, score: 0, sources: 0, reason: null }];
        entry.shown = true;
        return [
          {
            key,
            show,
            bucket,
            score: scoreEntry(entry, scale),
            sources: entry.support.size - (entry.support.has(TRENDING_KEY) ? 1 : 0),
            reason: reasonFor(entry).reason,
          },
        ];
      });
      items.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
      return { items, failed: [...failed] };
    },
    async nextRound(signal?: AbortSignal): Promise<ForYouRound> {
      const items: ForYouItem[] = [];
      let failedSources = 0;
      let animeRateLimited = false;
      let exhausted = false;
      for (let attempt = 0; attempt < MAX_FETCHES_PER_ROUND; attempt++) {
        const fetched = await fetchSeeds(signal);
        if (signal?.aborted) break;
        failedSources += fetched.failedSources;
        animeRateLimited ||= fetched.animeRateLimited;
        exhausted = fetched.fetched === 0;
        items.push(...emit(ROUND_SIZE - items.length));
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
