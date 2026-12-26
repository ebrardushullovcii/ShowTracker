import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { requestAniList } from "../lib/api/anilist.ts";
import { searchJikan } from "../lib/api/jikan.ts";
import { requestTvMaze } from "../lib/api/tvmaze.ts";

// TMDB reads its credentials at module load. All requests below use mocked fetch.
process.env.EXPO_PUBLIC_TMDB_API_KEY = "test-key";
const { getTmdbCandidateList, requestTmdb } = await import("../lib/api/tmdb.ts");

test("an explicit trailer refresh bypasses just its candidate page and keeps the last good response on failure", async t => {
  let reply = 1;
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    reply ? Response.json({ results: [{ id: reply, title: "Film" }], page: 1, total_pages: 2 }) :
      new Response("Offline", { status: 503 }));
  const read = async (page, cache) =>
    (await getTmdbCandidateList("movie", "/discover/movie", { page }, { cache })).candidates[0].show.tmdbId;
  assert.equal(await read(1), 1);
  assert.equal(await read(2), 1);
  reply = 2;
  assert.equal(await read(1), 1);
  assert.equal(await read(1, false), 2);
  assert.equal(await read(2), 1);
  reply = 0;
  await assert.rejects(read(1, false), { status: 503 });
  assert.equal(await read(1), 2);
  assert.equal(fetch.mock.callCount(), 4);
});

const requests = {
  TMDB: signal => requestTmdb("/test", {}, { signal }),
  TVMaze: signal => requestTvMaze("/test", {}, signal),
  Jikan: signal => searchJikan("test", 1, { signal }),
  AniList: signal => requestAniList("query Test", {}, { signal }),
};

for (const [name, request] of Object.entries(requests)) {
  test(`${name} preserves the status and body of text, empty and JSON errors`, async t => {
    for (const [raw, body] of [["Bad gateway", "Bad gateway"], ["", ""], ['{"code":12}', { code: 12 }]]) {
      const fetch = t.mock.method(globalThis, "fetch", async () => new Response(raw, { status: 502 }));
      await assert.rejects(request(), { status: 502, body });
      fetch.mock.restore();
    }
  });

  test(`${name} cancels a 429 wait without retrying`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const fetch = t.mock.method(globalThis, "fetch", async () =>
      new Response("busy", { status: 429, headers: { "Retry-After": "60" } }));
    const controller = new AbortController();
    const pending = request(controller.signal);
    await setImmediate();
    assert.equal(getEventListeners(controller.signal, "abort").length, 1);
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
    t.mock.timers.tick(120_000);
    await setImmediate();
    assert.equal(fetch.mock.callCount(), 1);
  });

  test(`${name} releases retry listeners and preserves the final 429 body`, async t => {
    // Start beyond any shared cooldown from the cancelled request.
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() + 120_000 });
    const fetch = t.mock.method(globalThis, "fetch", async () =>
      new Response("busy", { status: 429, headers: { "Retry-After": "1" } }));
    const { signal } = new AbortController();
    const rejected = assert.rejects(request(signal), { status: 429, body: "busy" });
    for (let attempt = 1; attempt <= 3; attempt++) {
      await setImmediate();
      assert.equal(fetch.mock.callCount(), attempt);
      assert.equal(getEventListeners(signal, "abort").length, 1);
      t.mock.timers.tick(1500);
    }
    await rejected;
    assert.equal(fetch.mock.callCount(), 4);
    assert.equal(getEventListeners(signal, "abort").length, 0);
  });
}
