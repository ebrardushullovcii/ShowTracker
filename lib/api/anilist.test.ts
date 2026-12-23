import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { searchAniList } from "./anilist";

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
