import assert from "node:assert/strict";
import test from "node:test";
import type { NormalizedShow } from "../api/types";
import {
  candidateKey,
  createForYouSession,
  pickSeeds,
  type ForYouFetchers,
  type ForYouSessionOptions,
  type ForYouTab,
  type SeedFetch,
  type SourceCandidate,
} from "./session";
import type { TasteProfile, TasteSeed } from "./taste-profile";

const NOW = Date.UTC(2026, 11, 22);

type Kind = "tv" | "movie" | "anime-tv" | "anilist";

function title(kind: Kind, id: number, patch: Partial<SourceCandidate["signals"]> & { year?: number; poster?: boolean } = {}): SourceCandidate {
  const { year = 2018, poster = true, ...signals } = patch;
  const mediaType = kind === "movie" ? "movie" : kind === "anilist" ? "anime" : "tv";
  const show: NormalizedShow = {
    id: `${kind}:${id}`,
    mediaType,
    title: `${kind} ${id}`,
    firstAired: `${year}-01-01`,
    posterUrl: poster ? "poster" : undefined,
    ...(kind === "anilist" ? { anilistId: id } : { tmdbId: id }),
  };
  return {
    show,
    signals: {
      genres: ["drama"],
      voteAverage: 8,
      voteCount: kind === "anilist" ? null : 2000,
      japaneseAnimation: kind === "anime-tv" || kind === "anilist",
      ...signals,
    },
  };
}

function seed(key: string, weight = 1, patch: Partial<TasteSeed> = {}): TasteSeed {
  const [mediaType, id] = key.split(":");
  return {
    key,
    mediaType: mediaType as TasteSeed["mediaType"],
    ...(mediaType === "anime" ? { anilistId: Number(id) } : { tmdbId: Number(id) }),
    title: `Seed ${key}`,
    weight,
    relation: "watched",
    confident: true,
    ...patch,
  };
}

function profileOf(seeds: TasteSeed[], avoid: TasteSeed[] = []): TasteProfile {
  return {
    seeds: [...seeds].sort((a, b) => b.weight - a.weight),
    avoid,
    era: { tv: null, movie: null, anime: null },
  };
}

type World = {
  lists?: Record<string, SourceCandidate[] | Error>;
  animeSeeds?: string[];
  trending?: Partial<Record<"tv" | "movie", SourceCandidate[]>>;
  acclaimed?: Partial<Record<"tv" | "anime" | "movie", SourceCandidate[]>>;
};

function fetchersFor(world: World, calls: string[] = []): ForYouFetchers {
  return {
    async seedRecommendations(source, page): Promise<SeedFetch> {
      const key = `${source.mediaType}:${source.mediaType === "anime" ? source.anilistId : source.tmdbId}`;
      calls.push(`${key}#${page}`);
      const list = world.lists?.[key] ?? [];
      if (list instanceof Error) throw list;
      return {
        seed: page === 1
          ? { title: source.title, genres: ["drama"], voteAverage: 8, voteCount: 1000, japaneseAnimation: world.animeSeeds?.includes(key) ?? false }
          : null,
        candidates: page === 1 ? list : [],
        hasMore: false,
      };
    },
    async trending(mediaType) {
      calls.push(`trending:${mediaType}`);
      return world.trending?.[mediaType] ?? [];
    },
    async acclaimed(bucket, page) {
      calls.push(`acclaimed:${bucket}#${page}`);
      return page === 1 ? world.acclaimed?.[bucket] ?? [] : [];
    },
  };
}

function start(profile: TasteProfile, world: World, options: Partial<ForYouSessionOptions> & { tab?: ForYouTab; calls?: string[] } = {}) {
  const { calls, ...rest } = options;
  return createForYouSession({
    profile,
    tab: "all",
    turn: 0,
    now: NOW,
    fetchers: fetchersFor(world, calls),
    isTracked: () => false,
    seedMeta: new Map(),
    animeTitles: new Map(),
    ...rest,
  });
}

const titles = (items: { show: NormalizedShow }[]) => items.map((item) => item.show.title);

test("a title several of the viewer's shows point to outranks the first pick of one show", async () => {
  const shared = title("tv", 500);
  const session = start(profileOf([seed("tv:1", 1.2), seed("tv:2"), seed("tv:3"), seed("tv:4")]), {
    lists: {
      "tv:1": [title("tv", 100), title("tv", 101), shared],
      "tv:2": [title("tv", 200), title("tv", 201), shared],
      "tv:3": [title("tv", 300), title("tv", 301), shared],
      "tv:4": [title("tv", 400)],
    },
  });
  const { items } = await session.nextRound();
  assert.equal(items[0].show.title, "tv 500");
  assert.equal(items[0].sources, 3);
  // The reason names the viewer's title that speaks for it most strongly.
  assert.deepEqual(items[0].reason, { kind: "seed", title: "Seed tv:1", relation: "watched" });
});

test("tracked titles, titles without artwork and repeats are never shown, and the session says when it is spent", async () => {
  const session = start(profileOf([seed("tv:1"), seed("movie:2")]), {
    lists: {
      "tv:1": [title("tv", 10), title("tv", 11), title("tv", 12, { poster: false })],
      "movie:2": [title("movie", 20), title("movie", 21)],
    },
  }, { isTracked: (show) => show.tmdbId === 11 });
  const first = await session.nextRound();
  assert.deepEqual(titles(first.items).sort(), ["movie 20", "movie 21", "tv 10"]);
  assert.equal(first.done, true);
  const second = await session.nextRound();
  assert.deepEqual(second.items, []);
  assert.equal(second.done, true);
});

test("reputation and era decide between equally supported titles", async () => {
  const profile = profileOf([seed("tv:1")]);
  profile.era.tv = { floor: 1997, early: 2006 };
  const session = start(profile, {
    lists: {
      "tv:1": [
        title("tv", 10, { voteAverage: 8.4, voteCount: 12 }),
        title("tv", 11, { voteAverage: 6.1, voteCount: 4000 }),
        title("tv", 12, { voteAverage: 8.2, voteCount: 3000, year: 1968 }),
        title("tv", 13, { voteAverage: 8.2, voteCount: 3000 }),
        title("tv", 14, { voteAverage: 0, voteCount: 0, year: 2027 }),
      ],
    },
  });
  const order = titles((await session.nextRound()).items);
  // Listed fourth, shown first: well loved by many, from the viewer's era.
  assert.equal(order[0], "tv 13");
  assert.ok(order.indexOf("tv 13") < order.indexOf("tv 10"), "a handful of votes is not a reputation");
  assert.equal(order.includes("tv 12"), false, "far older than anything in the library");
  assert.ok(order.indexOf("tv 14") < order.indexOf("tv 11"), "unreleased titles are not punished for having no votes");
});

test("anime tracked as TV fills the Anime tab and stays out of TV, whichever provider it came from", async () => {
  const world: World = {
    animeSeeds: ["tv:2"],
    lists: {
      "tv:1": [title("tv", 10), title("anime-tv", 11)],
      "tv:2": [title("anime-tv", 20), title("tv", 21)],
      "anime:3": [title("anilist", 30)],
      "movie:4": [title("movie", 40)],
    },
  };
  const profile = profileOf([seed("tv:1"), seed("tv:2"), seed("anime:3"), seed("movie:4")]);
  const shown = async (tab: ForYouTab) => titles((await start(profile, world, { tab }).nextRound()).items).sort();

  assert.deepEqual(await shown("tv"), ["tv 10", "tv 21"]);
  assert.deepEqual(await shown("anime"), ["anilist 30", "anime-tv 11", "anime-tv 20"]);
  assert.deepEqual(await shown("movie"), ["movie 40"]);
  assert.equal((await shown("all")).length, 6);

  // Once a tracked TV title is known to be anime, the TV tab stops asking for it.
  const calls: string[] = [];
  const animeTitles = new Map([["tv:2", true], ["tv:1", false]]);
  await start(profile, world, { tab: "tv", calls, animeTitles }).nextRound();
  assert.equal(calls.includes("tv:2#1"), false);
  assert.equal(calls.includes("tv:1#1"), true);
});

test("the same anime arriving from both providers is shown once", async () => {
  const fromTmdb = title("anime-tv", 20);
  const fromAnilist = title("anilist", 30);
  fromAnilist.show.title = fromTmdb.show.title;
  const session = start(profileOf([seed("tv:1"), seed("anime:3")]), {
    lists: { "tv:1": [fromTmdb], "anime:3": [fromAnilist] },
  }, { tab: "anime" });
  const { items } = await session.nextRound();
  assert.equal(items.length, 1);
  assert.equal(items[0].sources, 2);
});

test("an acclaimed title is suggested only when its audience watches what is in the library", async () => {
  const loved = title("tv", 900);
  const unrelated = title("tv", 901);
  const disliked = title("tv", 902);
  const calls: string[] = [];
  // Sixty tracked titles: far more than one fetch samples.
  const library = Array.from({ length: 60 }, (_, i) => seed(`tv:${i + 1}`, 1 - i / 100));
  const session = start(profileOf(library, [seed("tv:700", 1)]), {
    acclaimed: { tv: [loved, unrelated, disliked, title("tv", 61)] },
    lists: {
      "tv:900": [title("tv", 58), title("tv", 59), title("tv", 60)],
      "tv:901": [title("tv", 8000), title("tv", 8001)],
      "tv:902": [title("tv", 60), title("tv", 700)],
    },
  }, { tab: "tv", calls, isTracked: (show) => (show.tmdbId ?? 0) <= 61 });
  const { items } = await session.nextRound();
  assert.deepEqual(titles(items), ["tv 900", "tv 902"]);
  assert.equal(items[0].sources, 3);
  assert.equal(items[0].reason?.kind, "seed");
  // Its audience also watches something the viewer gave up on.
  assert.ok(items[1].score < items[0].score / 2);
  // A tracked title on the list is not checked at all.
  assert.equal(calls.includes("tv:61#1"), false);
  assert.equal(calls.filter((call) => call.startsWith("tv:90")).length, 3);
});

test("popular this week surfaces only as a modest pick and says so", async () => {
  const session = start(profileOf([seed("tv:1")]), {
    lists: { "tv:1": [title("tv", 10)] },
    trending: { tv: [title("tv", 50), title("tv", 10)] },
  }, { tab: "tv" });
  const { items } = await session.nextRound();
  assert.deepEqual(titles(items), ["tv 10", "tv 50"]);
  assert.deepEqual(items[1].reason, { kind: "trending" });
  assert.equal(items[1].sources, 0);
});

test("one failing source does not empty the page, and an anime rate limit is reported", async () => {
  const session = start(profileOf([seed("tv:1"), seed("tv:2"), seed("anime:3")]), {
    lists: {
      "tv:1": [title("tv", 10)],
      "tv:2": new Error("network"),
      "anime:3": Object.assign(new Error("slow down"), { status: 429 }),
    },
  });
  const round = await session.nextRound();
  assert.deepEqual(titles(round.items), ["tv 10"]);
  assert.equal(round.failedSources, 2);
  assert.equal(round.animeRateLimited, true);

  // While the provider cools down it is not asked again.
  const calls: string[] = [];
  await start(profileOf([seed("tv:1"), seed("anime:3")]), { lists: { "tv:1": [title("tv", 10)] } }, {
    calls,
    animeAllowed: () => false,
  }).nextRound();
  assert.equal(calls.some((call) => call.startsWith("anime:")), false);
});

test("the same day and turn give the same page; a refresh leads with something else", async () => {
  const library = Array.from({ length: 80 }, (_, i) => seed(`tv:${i + 1}`, 1 + (i % 7) / 10));
  const lists = Object.fromEntries(
    library.map((item, i) => [item.key, [title("tv", 1000 + i), title("tv", 2000 + (i % 9))]])
  );
  const page = async (turn: number, recentlyShown: string[][] = []) =>
    (await start(profileOf(library), { lists }, { tab: "tv", turn, recentlyShown }).nextRound()).items;

  const first = await page(0);
  assert.deepEqual(titles(await page(0)), titles(first));
  assert.ok(first.length >= 20);
  const refreshed = await page(1, [first.map((item) => item.key)]);
  assert.notDeepEqual(titles(refreshed), titles(first));
  const seenBefore = new Set(first.map((item) => item.key));
  const firstRepeat = refreshed.findIndex((item) => seenBefore.has(item.key));
  assert.ok(firstRepeat === -1 || firstRepeat >= 15, "new picks lead a refreshed page");
  assert.equal(
    refreshed.slice(Math.max(firstRepeat, 0)).every((item) => firstRepeat === -1 || seenBefore.has(item.key)),
    true,
    "earlier picks only fill what is left"
  );
  // With nothing new left, the earlier picks return rather than leaving the page empty.
  const small = profileOf([seed("tv:1")]);
  const only = { lists: { "tv:1": [title("tv", 10), title("tv", 11)] } };
  const again = await start(small, only, { tab: "tv", turn: 1, recentlyShown: [["tmdb:tv:11"], ["tmdb:tv:10"]] }).nextRound();
  assert.deepEqual(titles(again.items), ["tv 11", "tv 10"]);
});

test("more pages keep coming from the rest of the library without repeating", async () => {
  const library = Array.from({ length: 70 }, (_, i) => seed(`movie:${i + 1}`, 1));
  const lists = Object.fromEntries(
    library.map((item, i) => [item.key, [title("movie", 1000 + i), title("movie", 2000 + i)]])
  );
  const session = start(profileOf(library), { lists }, { tab: "movie" });
  const seen = new Set<string>();
  let rounds = 0;
  for (; rounds < 12; rounds++) {
    const round = await session.nextRound();
    for (const item of round.items) {
      assert.equal(seen.has(item.key), false, `${item.key} repeated`);
      seen.add(item.key);
    }
    if (round.done) break;
  }
  assert.equal(seen.size, 140);
  assert.ok(rounds < 12, "the session ends once the library is spent");
});

test("dated activity leads each fetch and an imported back catalogue only fills in", () => {
  const random = () => 0.5;
  const dated = Array.from({ length: 30 }, (_, i) => ({ key: `d${i}`, weight: 2 - i / 100, confident: true }));
  const imported = Array.from({ length: 300 }, (_, i) => ({ key: `i${i}`, weight: 0.5, confident: false }));
  const picked = pickSeeds([...dated, ...imported], 10, random);
  assert.equal(picked.length, 10);
  assert.equal(picked.filter((item) => item.confident).length, 8);
  // With little dated activity, the back catalogue makes up the difference.
  assert.equal(pickSeeds([...dated.slice(0, 3), ...imported], 10, random).filter((item) => item.confident).length, 3);
  assert.equal(pickSeeds(imported, 10, random).length, 10);
  assert.equal(candidateKey(title("anilist", 7).show), "anilist:anime:7");
});

test("titles handed in are ranked by who else in the library their audience watches", async () => {
  const calls: string[] = [];
  const session = start(profileOf([seed("tv:1", 2), seed("movie:2", 1), seed("tv:3", 1)], [seed("tv:9", 1)]), {
    lists: {
      "movie:100": [title("movie", 77), title("tv", 1), title("movie", 2)],
      "movie:101": [title("tv", 3)],
      "movie:102": [title("movie", 88)],
      "movie:103": [title("tv", 3), title("tv", 9)],
      "movie:104": new Error("offline"),
    },
  }, { calls });
  const fresh = { year: 2026, voteCount: 3 };
  const { items, failed } = await session.scoreTitles([
    title("movie", 102, fresh), title("movie", 103, fresh), title("movie", 101, fresh), title("movie", 100, fresh), title("movie", 104, fresh),
  ]);

  assert.deepEqual(items.map((item) => item.show.tmdbId), [100, 101, 103, 102]);
  assert.equal(items[3].score, 0);
  assert.deepEqual(items[0].reason, { kind: "seed", title: "Seed tv:1", relation: "watched" });
  assert.deepEqual(failed, ["tmdb:movie:104"]);
  // One request per title, and none for the library itself.
  assert.deepEqual(calls.sort(), ["movie:100#1", "movie:101#1", "movie:102#1", "movie:103#1", "movie:104#1"]);
});

test("a title ranked for the caller is not offered again as a pick", async () => {
  const shared = title("tv", 500);
  const session = start(profileOf([seed("tv:1"), seed("tv:2")]), {
    lists: { "tv:1": [shared, title("tv", 100)], "tv:2": [shared], "tv:500": [title("tv", 1)] },
  });
  const { items } = await session.scoreTitles([shared]);
  assert.equal(items[0].show.tmdbId, 500);
  assert.deepEqual(titles((await session.nextRound()).items), ["tv 100"]);
});
