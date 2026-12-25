import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { getAniListMediaById, getAniListRecommendations, searchAniList } from "./anilist";
import { getJikanAnime } from "./jikan";

const found = { data: { Page: { pageInfo: { total: 0, currentPage: 1, lastPage: 1 }, media: [] } } };
let asked = 0;
let word = 0;
const optional = { optional: true };
const search = (options?: Parameters<typeof searchAniList>[4]) => searchAniList(`title ${(word += 1)}`, 1, 20, undefined, options);
const settle = async () => {
  for (let i = 0; i < 30; i += 1) await Promise.resolve();
};
/** AniList as it is: when it has had enough, it says for how long. */
function provider(t: TestContext, state: { busy: boolean }) {
  asked = 0;
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    asked += 1;
    if (init?.signal?.aborted) throw new Error("Aborted");
    return state.busy
      ? new Response("{}", { status: 429, headers: { "Retry-After": "60" } })
      : new Response(JSON.stringify(found), { status: 200 });
  });
}
let clock = 1_800_000_000_000;
function time(t: TestContext) {
  // Every test begins after whatever the one before it left behind.
  clock += 600_000;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: clock });
}

test("a search does not wait while AniList turns us away, and does not ask again meanwhile", async (t) => {
  time(t);
  const state = { busy: true };
  provider(t, state);
  await assert.rejects(search(optional), { status: 429 });
  for (let i = 0; i < 10; i += 1) await assert.rejects(search(optional), { status: 429 });
  assert.equal(asked, 1);
  // A category has no other source. It waits for its turn, with one request.
  state.busy = false;
  let there = false;
  const category = search().then(() => (there = true));
  await settle();
  t.mock.timers.tick(59_000);
  await settle();
  assert.deepEqual([there, asked], [false, 1]);
  t.mock.timers.tick(1500);
  await category;
  assert.equal(asked, 2);
  await search(optional);
});

test("searching a lot leaves room for what has no other source", async (t) => {
  time(t);
  provider(t, { busy: false });
  let turnedAway = 0;
  for (let i = 0; i < 40; i += 1) await search(optional).catch(() => (turnedAway += 1));
  assert.ok(asked <= 20 && turnedAway >= 20, `${asked} asked`);
  const before = asked;
  await search();
  await search();
  assert.equal(asked, before + 2);
  t.mock.timers.tick(61_000);
  await search(optional);
});

test("a search that was replaced stops waiting and is not repeated", async (t) => {
  time(t);
  provider(t, { busy: true });
  const controller = new AbortController();
  const waiting = search({ signal: controller.signal });
  await settle();
  assert.equal(asked, 1);
  controller.abort();
  await assert.rejects(waiting, { name: "AbortError" });
  t.mock.timers.tick(300_000);
  await settle();
  assert.equal(asked, 1);
});

test("a title does not wait for the source that only fills its gaps", async (t) => {
  time(t);
  const media = { id: 21, idMal: 21, title: { english: "One Piece" }, episodes: null, duration: 24, status: "RELEASING", startDate: { year: 1999, month: 10, day: 20 } };
  let gaveUp = false;
  t.mock.method(globalThis, "fetch", (url: unknown, init?: RequestInit) => {
    if (/anilist/.test(String(url))) return Promise.resolve(new Response(JSON.stringify({ data: { Media: media } }), { status: 200 }));
    return new Promise((_, reject) => {
      init?.signal?.addEventListener("abort", () => {
        gaveUp = true;
        reject(new Error("Aborted"));
      });
    });
  });
  let title: string | undefined;
  const page = getAniListMediaById(21).then((show) => (title = show?.title));
  await settle();
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(title, undefined);
  t.mock.timers.tick(600);
  await page;
  assert.deepEqual([title, gaveUp], ["One Piece", true]);
});

test("a page of anime suggestions has its gaps filled side by side, no faster than Jikan allows, and keeps its order", async (t) => {
  time(t);
  const whole = (id: number) => ({ id, idMal: id, type: "ANIME", title: { english: `Whole ${id}` }, episodes: 12, duration: 24, startDate: { year: 2020, month: 1, day: 1 } });
  const airing = (id: number) => ({ ...whole(id), title: { english: `Airing ${id}` }, episodes: null });
  const media = [airing(901), whole(902), airing(903), airing(904), { ...whole(905), type: "MANGA" }, airing(906), airing(907), whole(908), airing(909)];
  const began = Date.now();
  const asked: { id: number; at: number }[] = [];
  t.mock.method(globalThis, "fetch", (url: unknown, init?: RequestInit) => {
    if (/anilist/.test(String(url))) {
      const nodes = media.map((mediaRecommendation) => ({ mediaRecommendation }));
      const recommendations = { pageInfo: { total: nodes.length, currentPage: 1, lastPage: 1 }, nodes };
      return Promise.resolve(new Response(JSON.stringify({ data: { Media: { recommendations } } }), { status: 200 }));
    }
    // Jikan, never answering: each title waits for it as long as it is allowed to.
    asked.push({ id: Number(String(url).split("/").pop()), at: Date.now() - began });
    return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("Aborted"))));
  });
  let titles: string[] | undefined;
  let took = 0;
  const page = getAniListRecommendations(900, 1, 10).then((result) => {
    titles = result.items.map((show) => show.title);
    took = Date.now() - began;
  });
  for (let waited = 0; waited < 4000 && !titles; waited += 20) {
    await settle();
    t.mock.timers.tick(20);
  }
  await page;
  assert.deepEqual(titles, ["Airing 901", "Whole 902", "Airing 903", "Airing 904", "Airing 906", "Airing 907", "Whole 908", "Airing 909"]);
  assert.deepEqual(asked.map(({ id }) => id), [901, 903, 904, 906, 907, 909]);
  for (const { at } of asked) assert.ok(asked.filter((other) => other.at >= at && other.at < at + 1000).length <= 3, `${at}ms`);
  // One after the other these six held the page for nine seconds.
  assert.ok(took <= 3300, `${took}ms`);
});

test("a title Jikan has already answered for does not take a turn", async (t) => {
  time(t);
  const airing = (id: number) => ({ id, idMal: id, type: "ANIME", title: { english: `Airing ${id}` }, episodes: null, duration: 24, startDate: { year: 2020, month: 1, day: 1 } });
  const media = [airing(921), airing(922), airing(923)];
  let jikan = 0;
  t.mock.method(globalThis, "fetch", (url: unknown) => {
    if (/anilist/.test(String(url))) {
      const nodes = media.map((mediaRecommendation) => ({ mediaRecommendation }));
      const recommendations = { pageInfo: { total: 3, currentPage: 1, lastPage: 1 }, nodes };
      return Promise.resolve(new Response(JSON.stringify({ data: { Media: { recommendations } } }), { status: 200 }));
    }
    jikan += 1;
    const id = Number(String(url).split("/").pop());
    return Promise.resolve(new Response(JSON.stringify({ data: { mal_id: id, title: `Airing ${id}`, episodes: 24 } }), { status: 200 }));
  });
  const load = async (seed: number) => {
    let items: { totalEpisodes?: number }[] | undefined;
    const page = getAniListRecommendations(seed, 1, 10).then((result) => (items = result.items));
    let waited = 0;
    for (; waited < 4000 && !items; waited += 20) {
      await settle();
      t.mock.timers.tick(20);
    }
    await page;
    return { waited, episodes: items?.map((show) => show.totalEpisodes) };
  };
  const first = await load(920);
  assert.deepEqual([first.episodes, jikan], [[24, 24, 24], 3]);
  // Another seed suggests the same three. Nothing is asked, and nothing is waited for.
  const again = await load(930);
  assert.deepEqual([again.episodes, jikan], [[24, 24, 24], 3]);
  assert.ok(again.waited <= 40, `${again.waited}ms`);
});

test("a queued Jikan recommendation reuses the result cached while waiting", async (t) => {
  time(t);
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ data: { mal_id: 941, title: "Shared", episodes: 12 } }));
  const first = getJikanAnime(941, { recommendation: true });
  const queued = getJikanAnime(941, { recommendation: true });
  const result = await first;
  t.mock.timers.tick(340);
  assert.equal(await queued, result);
  assert.equal(fetch.mock.callCount(), 1);
});

test("overlapping recommendations share Jikan spacing, respect Retry-After and cancel queued work", async (t) => {
  time(t);
  const starts: number[] = [];
  t.mock.method(globalThis, "fetch", async (url: unknown) => {
    if (/anilist/.test(String(url))) {
      const nodes = [951, 952, 953].map(id => ({
        mediaRecommendation: { id, idMal: id, type: "ANIME", title: { english: "Airing" } },
      }));
      return Response.json({ data: { Media: { recommendations: { nodes } } } });
    }
    starts.push(Date.now());
    return new Response("{}", { status: 429, headers: { "Retry-After": "60" } });
  });
  const controller = new AbortController();
  const first = getAniListRecommendations(950, 1, 10, { signal: controller.signal });
  const second = getAniListRecommendations(960);
  await settle();
  // Active backoff rejects immediately, even before the spacing timer expires.
  await assert.rejects(getJikanAnime(961, { recommendation: true }), /rate limited/);
  t.mock.timers.tick(340);
  await settle();
  controller.abort();
  await assert.rejects(first, { name: "AbortError" });
  await second;
  t.mock.timers.tick(61_000);
  await settle();
  assert.equal(starts.length, 1);
});
