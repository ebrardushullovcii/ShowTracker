import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { initDb, upsertLibraryItem, reconcile, recordAppliedBatch } from "./schedule-confidence.mjs";
import * as shared from "./shared-catalogue.mjs";
import { captureRun } from "./catalogue-capture.mjs";

const day = 86400000;
export const streamingAt = Date.parse("2027-01-01T08:00:00Z");
export function streamingFixture(t) {
  const db = new DatabaseSync(":memory:");
  initDb(db);
  t.after(() => db.close());
  const show = { showId: "series", mediaType: "tv", title: "Dexter: Resurrection", showStatus: "returning",
    tmdbId: 259909, tvmazeId: 78665, imdbId: "tt33043892", totalEpisodes: 20 };
  const episodes = Array.from({ length: 10 }, (_, i) => ({
    season_number: 2, episode_number: i + 1, id: i === 9 ? 7784673 : i + 1, show_id: show.tmdbId,
    name: i === 9 ? "Now You See Me" : "Chapter " + (i + 1),
    air_date: new Date(streamingAt + 2 * day - (9 - i) * 7 * day).toISOString().slice(0, 10),
  }));
  const season = { id: 479648, season_number: 2, episodes };
  const details = { id: show.tmdbId, name: show.title, status: "Returning Series", external_ids: { imdb_id: show.imdbId },
    number_of_seasons: 2, number_of_episodes: 20, last_episode_to_air: episodes[8], next_episode_to_air: episodes[9],
    seasons: [1, 2].map(season_number => ({ season_number, episode_count: 10 })) };
  const maze = Array.from({ length: 20 }, (_, i) => {
    const airdate = i < 10 ? "2025-09-01" : new Date(streamingAt - (19 - i) * 7 * day).toISOString().slice(0, 10);
    return { season: i < 10 ? 1 : 2, number: i % 10 + 1, id: i === 19 ? 3791179 : i + 1,
      name: i < 10 ? "Earlier " + i : episodes[i - 10].name, airdate, airtime: "", airstamp: airdate + "T12:00:00+00:00" };
  });
  t.mock.method(globalThis, "fetch", async url => {
    const path = new URL(url).pathname;
    if (path.endsWith("/episodes") && maze.unavailable) throw new Error("temporary provider failure");
    if (path.endsWith("/episodes")) return Response.json(maze);
    if (details.unavailable) throw new Error("temporary primary outage");
    if (path.endsWith("/season/2")) return Response.json(season);
    assert.ok(path.endsWith("/tv/259909"));
    return Response.json(details);
  });
  async function run(when, prior = 19, counts = [19, 18, 0]) {
    // Replace the export as the live worker does. A 20/20 viewer can be
    // credited with 19 at the next import without becoming a second user.
    db.exec("DELETE FROM library_items");
    for (const [i, n] of counts.entries()) upsertLibraryItem(db, { ...show, userId: "u" + i,
      showVersion: JSON.stringify([1,prior,20,2,"returning",null,"tv",259909,null,78665,null,null,show.imdbId]),
      status: n > 0 ? "watching" : "plan_to_watch", watchedEpisodesCount: n, remainingEpisodes: Math.max(0, prior - n) });
    const sync = await reconcile(db, { nowMs: when, fetchProviders: true, capture: captureRun(), shared });
    if (details.unavailable || maze.unavailable || maze.incomplete || season.incomplete) assert.ok(sync.realProviderErrors > 0);
    else assert.equal(sync.realProviderErrors, 0);
    const deltas = db.prepare("SELECT payload_json FROM convex_deltas WHERE applied_at IS NULL").all()
      .map(r => JSON.parse(r.payload_json));
    assert.ok(deltas.length <= 1);
    if (deltas.length) recordAppliedBatch(db, deltas, {});
    return deltas[0];
  }
  return { run, maze, season, details };
}
