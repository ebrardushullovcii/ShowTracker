import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

process.env.EXPO_PUBLIC_TMDB_API_KEY = "fixture";
const { getTmdbSeasonDetails, getTmdbShowDetails } = await import("../lib/api/tmdb.ts");

test("reopening a show gets fresh TMDB data, even when a trailer has just cached the same details", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  let aired = 1;
  const fetch = t.mock.method(globalThis, "fetch", async (url) =>
    Response.json(/\/season\//.test(String(url))
      ? { season_number: 1, episodes: Array.from({ length: aired }, (_, i) => ({ episode_number: i + 1 })) }
      : { id: 7001, episode_run_time: [24], number_of_episodes: aired }));
  const open = async (options) => {
    const show = await getTmdbShowDetails("tv", 7001, { includeCredits: true, ...options });
    const season = await getTmdbSeasonDetails(7001, 1, options);
    return [show.number_of_episodes, season.episodes.length];
  };

  assert.deepEqual(await open({ cache: true }), [1, 1]);
  assert.deepEqual(await open(), [1, 1]);
  aired = 2;
  t.mock.timers.tick(60_000);
  assert.deepEqual(await open(), [2, 2]);
  aired = 3;
  assert.deepEqual(await open(), [3, 3]);
  assert.equal(fetch.mock.callCount(), 8);
  // The cached copy was there all along and was never used.
  assert.deepEqual(await open({ cache: true }), [1, 1]);
  assert.equal(fetch.mock.callCount(), 8);
});

test("Show Detail does not opt in to the TMDB details cache", () => {
  const file = new URL("../app/show/[id].tsx", import.meta.url);
  const source = ts.createSourceFile("show.tsx", readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const calls = { getTmdbShowDetails: [], getTmdbSeasonDetails: [] };
  const visit = (node) => {
    if (ts.isCallExpression(node)) calls[node.expression.getText(source)]?.push(node.getText(source));
    ts.forEachChild(node, visit);
  };
  visit(source);
  for (const [name, found] of Object.entries(calls)) {
    assert.ok(found.length > 0, `${name} is no longer called here`);
    for (const call of found) assert.doesNotMatch(call, /\bcache\b/);
  }
});
