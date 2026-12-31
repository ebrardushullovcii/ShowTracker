import assert from "node:assert/strict";
import test from "node:test";
import { getRelatedForTitle, getRelatedForViewer, pruneOlderThan, upsertBatch } from "../convex/franchises.ts";
import { database } from "./convex-test-db.mjs";

const item = (tmdbId, relation = "spinoff", mediaType = "tv") => ({ mediaType, tmdbId, title: `Title ${tmdbId}`, relation });
const link = (sourceKey, ...items) => ({ _id: `link-${sourceKey}`, sourceKey, sourceTitle: `Source ${sourceKey}`, items, updatedAt: 1 });
const tracked = (tmdbId, status, patch = {}) => ({
  _id: `projection-${tmdbId}-${status}`, userId: "owner", showId: `show-${tmdbId}`, mediaType: "tv", tmdbId, status, watchedEpisodesCount: 10, ...patch,
});

function fixture(tables) {
  const instance = database({ users: [{ _id: "owner" }], feedProjections: [], userFavorites: [], userShows: [], shows: [], franchiseLinks: [], ...tables });
  const scheduled = [];
  const ctx = {
    db: instance.db,
    auth: { getUserIdentity: async () => ({ subject: "owner|session" }) },
    scheduler: { runAfter: async (_delay, _fn, args) => void scheduled.push(args) },
  };
  return { instance, ctx, scheduled };
}
const targets = (matches) => matches.map((match) => match.item.tmdbId);

test("a title's relations are one lookup, and none is an empty list", async () => {
  const { ctx } = fixture({ franchiseLinks: [link("tv:1", item(10))] });
  assert.deepEqual(await getRelatedForTitle._handler(ctx, { mediaType: "tv", tmdbId: 1 }), { items: [item(10)] });
  assert.deepEqual(await getRelatedForTitle._handler(ctx, { mediaType: "movie", tmdbId: 1 }), { items: [] });
});

test("only watched and favorite titles speak, never dropped or planned ones, and the library is left out", async () => {
  const { ctx } = fixture({
    feedProjections: [
      tracked(1, "completed"), tracked(2, "dropped"), tracked(3, "plan_to_watch"), tracked(4, "completed"),
      // Dropped as anime, still finished as TV.
      tracked(5, "completed"), tracked(5, "dropped", { mediaType: "anime" }),
      tracked(6, "completed", { mediaType: "anime", anilistFormat: "MOVIE" }),
    ],
    userFavorites: [{ _id: "f2", userId: "owner", showId: "show-2" }, { _id: "f7", userId: "owner", showId: "show-7" }],
    shows: [{ _id: "show-2", mediaType: "tv", tmdbId: 2 }, { _id: "show-7", mediaType: "movie", tmdbId: 7 }],
    franchiseLinks: [
      link("tv:1", item(10), item(4)), link("tv:2", item(20)), link("tv:3", item(30)), link("tv:5", item(50)),
      link("movie:6", item(60)), link("movie:7", item(70)),
    ],
  });
  assert.deepEqual(targets(await getRelatedForViewer._handler(ctx, {})), [70, 10, 60]);
});

test("a title two of theirs lead to is listed once, under the one they watched most", async () => {
  const { ctx } = fixture({
    feedProjections: [tracked(1, "completed", { watchedEpisodesCount: 5 }), tracked(2, "completed", { watchedEpisodesCount: 279 })],
    franchiseLinks: [link("tv:1", item(10, "sequel")), link("tv:2", item(10, "spinoff"))],
  });
  const matches = await getRelatedForViewer._handler(ctx, {});
  assert.deepEqual(matches, [{ sourceKey: "tv:2", sourceTitle: "Source tv:2", item: item(10, "spinoff") }]);
});

test("a run adds and replaces rows, and pruning removes what it no longer lists page by page", async () => {
  const { instance, ctx, scheduled } = fixture({ franchiseLinks: [link("tv:1", item(10)), ...Array.from({ length: 150 }, (_, i) => link(`tv:${i + 100}`))] });
  const row = (sourceKey, ...items) => ({ sourceKey, sourceTitle: sourceKey, items });
  assert.deepEqual(await upsertBatch._handler(ctx, { rows: [row("tv:1", item(11)), row("tv:2"), row("tv:2", item(12))], updatedAt: 5 }), { inserted: 1, updated: 2 });
  let args = { cutoff: 5 };
  for (let runs = 0; args; runs += 1) {
    assert.ok(runs < 5);
    await pruneOlderThan._handler(ctx, args);
    args = scheduled.shift();
  }
  assert.deepEqual(instance.tables.franchiseLinks.map((entry) => [entry.sourceKey, entry.items[0].tmdbId]), [["tv:1", 11], ["tv:2", 12]]);
});
