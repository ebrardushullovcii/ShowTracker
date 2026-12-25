import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { getAniListRecommendations } from "./anilist";
import { getJikanAnime, getJikanRecommendationBackoffMs } from "./jikan";

const MINUTE = 60_000;
const ids = [1, 2, 3, 4];
type Answer = (id: number, init?: RequestInit) => Response | Promise<Response>;

const filled: Answer = (id) =>
  Response.json({ data: { mal_id: id, title: `Airing ${id}`, episodes: 24, duration: "24 min per ep" } });
const failing = (status: number, headers?: Record<string, string>) => new Response("{}", { status, headers });
const silent: Answer = (_id, init) =>
  new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("Aborted"))));

let clock = 1_900_000_000_000;
let seeds = 0;
/** Four suggestions with gaps that only Jikan can fill. Every test has its own titles and starts after older cooldowns. */
function setup(t: TestContext, first: Answer) {
  clock += 24 * 60 * MINUTE;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: clock });
  const seed = (seeds += 1) * 1000;
  const state = { answer: first, anilist: 0, jikan: [] as number[] };
  t.mock.method(globalThis, "fetch", async (url: unknown, init?: RequestInit) => {
    if (/anilist/.test(String(url))) {
      state.anilist += 1;
      const nodes = ids.map((n) => ({
        mediaRecommendation: {
          id: seed + n, idMal: seed + n, type: "ANIME", title: { english: `Airing ${n}` },
          startDate: { year: 2020, month: 1, day: 1 },
        },
      }));
      const pageInfo = { total: ids.length, currentPage: 1, lastPage: 1 };
      return Response.json({ data: { Media: { recommendations: { pageInfo, nodes } } } });
    }
    const id = Number(String(url).split("/").pop()) - seed;
    state.jikan.push(id);
    return state.answer(id, init);
  });
  const load = async (signal?: AbortSignal) => {
    let done = false;
    const page = getAniListRecommendations(seed, 1, 10, { signal }).finally(() => (done = true));
    page.catch(() => {});
    for (let waited = 0; waited < 5000 && !done; waited += 20) {
      for (let i = 0; i < 40; i += 1) await Promise.resolve();
      if (!done) t.mock.timers.tick(20);
    }
    assert.ok(done, "the page never settled");
    const { items } = await page;
    return items.map((show) => show.totalEpisodes);
  };
  return { seed, state, load };
}
const whole = 24;
const gap = undefined;

async function assertFullTtl(t: TestContext, { state, load }: ReturnType<typeof setup>, expected: unknown[]) {
  assert.deepEqual(await load(), expected);
  const jikan = state.jikan.length;
  t.mock.timers.tick(15 * MINUTE - 1000);
  assert.deepEqual(await load(), expected);
  assert.deepEqual([state.anilist, state.jikan.length], [1, jikan]);
  t.mock.timers.tick(1001);
  await load();
  assert.equal(state.anilist, 2);
}

test("a complete page is kept for the full 15 minutes", async (t) => {
  await assertFullTtl(t, setup(t, filled), [whole, whole, whole, whole]);
});

test("a title Jikan does not know leaves the page complete", async (t) => {
  await assertFullTtl(t, setup(t, (id) => (id === 2 ? failing(404) : filled(id))), [whole, gap, whole, whole]);
});

test("a title Jikan knows without episodes or duration leaves the page complete", async (t) => {
  const unknown: Answer = (id) =>
    id === 2 ? Response.json({ data: { mal_id: id, title: "Unknown", episodes: null, duration: null } }) : filled(id);
  await assertFullTtl(t, setup(t, unknown), [whole, gap, whole, whole]);
});

test("a 429 keeps the page only until the cooldown ends, then every gap is filled", async (t) => {
  const { state, load } = setup(t, (id) => (id === 2 ? failing(429, { "Retry-After": "60" }) : filled(id)));
  assert.deepEqual(await load(), [whole, gap, gap, gap]);
  // The titles after the one that was turned away are not asked for.
  assert.deepEqual(state.jikan, [1, 2]);
  const left = getJikanRecommendationBackoffMs();
  assert.ok(left > 50_000 && left <= 60_000, `${left}ms left`);

  state.answer = filled;
  t.mock.timers.tick(left - 1);
  assert.deepEqual(await load(), [whole, gap, gap, gap]);
  assert.deepEqual([state.anilist, state.jikan.length], [1, 2]);

  t.mock.timers.tick(2);
  assert.deepEqual(await load(), [whole, whole, whole, whole]);
  assert.deepEqual([state.anilist, state.jikan], [2, [1, 2, 2, 3, 4]]);
  // The filled page is an ordinary one again.
  t.mock.timers.tick(14 * MINUTE);
  await load();
  assert.equal(state.anilist, 2);
});

test("a cooldown longer than 15 minutes does not keep the page any longer than a complete one", async (t) => {
  const { state, load } = setup(t, () => failing(429, { "Retry-After": "3600" }));
  await load();
  t.mock.timers.tick(15 * MINUTE + 1);
  await load();
  assert.equal(state.anilist, 2);
});

const transient: Record<string, Answer> = {
  "a server error": () => failing(503),
  "a network error": () => Promise.reject(new TypeError("fetch failed")),
  "a timeout": silent,
};
for (const [name, fail] of Object.entries(transient)) {
  test(`${name} without a cooldown is not kept`, async (t) => {
    const { state, load } = setup(t, (id, init) => (id === 3 ? fail(id, init) : filled(id)));
    assert.deepEqual(await load(), [whole, whole, gap, whole]);
    assert.equal(getJikanRecommendationBackoffMs(), 0);
    state.answer = filled;
    assert.deepEqual(await load(), [whole, whole, whole, whole]);
    assert.deepEqual([state.anilist, state.jikan], [2, [1, 2, 3, 4, 3]]);
  });
}

test("a caller that leaves gets an abort, and nothing is kept, even during a cooldown", async (t) => {
  for (const answer of [silent, () => failing(429, { "Retry-After": "60" })]) {
    const { state, load } = setup(t, answer);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    await assert.rejects(load(controller.signal), { name: "AbortError" });
    state.answer = filled;
    t.mock.timers.tick(MINUTE + 1);
    assert.deepEqual(await load(), [whole, whole, whole, whole]);
    assert.equal(state.anilist, 2);
    t.mock.timers.reset();
    t.mock.restoreAll();
  }
});

test("only recommendation requests start the recommendation cooldown", async (t) => {
  const { seed } = setup(t, () => failing(429, { "Retry-After": "60" }));
  const controller = new AbortController();
  const page = getJikanAnime(seed + 9, { signal: controller.signal });
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
  assert.equal(getJikanRecommendationBackoffMs(), 0);
  controller.abort();
  await assert.rejects(page, { name: "AbortError" });
});
