import assert from "node:assert/strict";
import test from "node:test";
import { fetchTmdbDetails } from "./schedule-confidence.mjs";
import { reviewedSeasonSize, reviewedStreamingDates } from "../lib/api/reviewed-tv.ts";

process.env.EXPO_PUBLIC_TMDB_API_KEY = "fixture";
const { getTmdbSeasonDetails, getTmdbShowDetails } = await import("../lib/api/tmdb.ts");
const date = "2027-01-14";

function listings() {
  const episodes = [8138389, 8138396, 8138397, 8138398, 8138399, 8138400, 8325777, 8325778]
    .map((id, i) => ({ id, season_number: 2, episode_number: i + 1, show_id: 108545,
      name: i === 0 ? "A named premiere" : "Episode " + (i + 1),
      air_date: date, runtime: null, overview: "", vote_count: 0 }));
  const season = { id: 558039, season_number: 2, episodes };
  const old = { season_number: 1, episodes: Array.from({ length: 8 }, (_, i) =>
    ({ season_number: 1, episode_number: i + 1, air_date: "2024-03-21" })) };
  const series = { id: 108545, name: "3 Body Problem", external_ids: { imdb_id: "tt13016388" },
    number_of_episodes: 14, number_of_seasons: 2, episode_run_time: [60], status: "Returning Series",
    seasons: [{ season_number: 1, episode_count: 8 }, { season_number: 2, episode_count: 8, id: 558039 }],
    last_episode_to_air: old.episodes.at(-1), next_episode_to_air: episodes[0] };
  return { old, series, season };
}

test("nightly, Convex and the checklist agree on the six confirmed episodes", async t => {
  const { old, series, season } = listings();
  t.mock.method(globalThis, "fetch", async url => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith("/season/1")) return Response.json(old);
    if (pathname.endsWith("/season/2")) return Response.json(season);
    assert.ok(pathname.endsWith("/tv/108545"));
    if (searchParams.get("append_to_response")?.includes("season/2")) {
      // TMDB omits the season id on the appended response.
      return Response.json({ ...series, "season/2": { ...season, id: undefined } });
    }
    return Response.json(series);
  });
  const view = await getTmdbShowDetails("tv", 108545, { includeCredits: true });
  assert.equal(view.seasons[1].episode_count, 6);
  const detail = await getTmdbSeasonDetails(108545, 2);
  assert.equal(detail.id, 558039);
  assert.deepEqual(detail.episodes.map(e => e.episode_number), [1, 2, 3, 4, 5, 6]);
  const item = { media_type: "tv", tmdb_id: 108545, imdb_id: "tt13016388", show_status: "returning" };
  const before = await fetchTmdbDetails(item, Date.parse("2027-01-13"));
  assert.equal(before.metadata.releasedEpisodes, 8);
  assert.equal(before.providerEventPrune.seasonEpisodeCounts[1].episodeCount, 6);
  series.last_episode_to_air = season.episodes[7];
  series.next_episode_to_air = null;
  const after = await fetchTmdbDetails(item, Date.parse("2027-01-15"));
  assert.equal(after.metadata.releasedEpisodes, 14);
  assert.ok(after.events.every(e => e.seasonNumber !== 2 || e.episodeNumber <= 6));
  assert.equal((await getTmdbShowDetails("tv", 108545)).last_episode_to_air.episode_number, 6);
  assert.equal(season.episodes.length, 8);
  season.episodes[6].name = "New listing";
  assert.equal((await getTmdbSeasonDetails(108545, 2)).episodes.length, 8);
});

test("different IDs, real episodes and changed dates retire the correction", () => {
  for (const edit of [
    p => { p.series.id++; }, p => { p.series.external_ids.imdb_id = "tt111"; },
    p => { p.series.number_of_episodes = 16; }, p => { p.series.seasons[1].episode_count = 6; },
    p => { p.season.id++; }, p => { p.season.episodes[6].id++; },
    p => { p.season.episodes[7].show_id++; }, p => { p.season.episodes[0].air_date = null; },
    p => { p.season.episodes[7].air_date = "2027-01-21"; },
    p => { p.season.episodes[7].runtime = 52; }, p => { p.season.episodes[7].overview = "Episode"; },
    p => { p.season.episodes[6].vote_count = 1; }, p => { p.season.episodes[6].name = "Finale"; },
    p => { p.season.episodes.pop(); }, p => { p.season.episodes.reverse(); },
  ]) {
    const p = listings();
    edit(p);
    assert.equal(reviewedSeasonSize(p.series, p.season), null);
  }
});

test("only AMC's confirmed early release bridges its two premiere dates", () => {
  const episode = { id: 7929209, show_id: 207863, season_number: 3, episode_number: 1,
    name: "Salem Coven: Witch City", air_date: "2026-12-30" };
  const season = { id: 529586, season_number: 3, episodes: [episode, { episode_number: 2 }] };
  const start = Date.parse("2026-12-21T17:00:00Z");
  assert.equal(reviewedStreamingDates(207863, season, start - 1), season);
  assert.equal(reviewedStreamingDates(207863, season, Date.parse("2026-12-30")), season);
  assert.equal(reviewedStreamingDates(207864, season, start), season);
  const corrected = reviewedStreamingDates(207863, season, start);
  assert.equal(corrected.episodes[0].air_date, "2026-12-21");
  assert.equal(corrected.episodes[1], season.episodes[1]);
  assert.equal(episode.air_date, "2026-12-30");
  episode.air_date = "2027-01-06";
  assert.equal(reviewedStreamingDates(207863, season, start), season);
});

test("a verified Friday stream remains watchable while the Sunday TV listing is still future", async t => {
  const episode = { id: 7784671, show_id: 259909, season_number: 2, episode_number: 9,
    name: "Credit Where Credit is Due", air_date: "2026-12-27" };
  const next = { ...episode, id: 7784673, episode_number: 10, name: "Now You See Me", air_date: "2027-01-03" };
  const season = { id: 479648, season_number: 2, episodes: [
    ...Array.from({ length: 8 }, (_, i) => ({ episode_number: i + 1, air_date: "2026-12-20" })),
    episode, next,
  ] };
  const at = Date.parse("2026-12-25T12:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now: at - 1 });
  t.mock.method(globalThis, "fetch", async url => {
    assert.ok(new URL(url).pathname.endsWith("/tv/259909/season/2"));
    return Response.json(season);
  });
  const current = async () => (await getTmdbSeasonDetails(259909, 2, { cache: false })).episodes;
  assert.deepEqual(await current(), season.episodes);
  t.mock.timers.setTime(at);
  const entries = await current();
  assert.equal(entries[8].air_date, "2026-12-25");
  assert.equal(entries[8].id, episode.id);
  assert.deepEqual(entries.slice(0, 8), season.episodes.slice(0, 8));
  assert.deepEqual(entries[9], next);
  assert.equal(episode.air_date, "2026-12-27");
  for (const change of [
    s => { s.id++; }, s => { s.season_number++; }, s => { s.episodes.pop(); },
    s => { s.episodes[8].id++; }, s => { s.episodes[8].show_id++; }, s => { s.episodes[8].season_number++; },
    s => { s.episodes[8].episode_number++; }, s => { s.episodes[8].name = "A different episode"; },
    s => { s.episodes[8].air_date = null; }, s => { s.episodes[8].air_date = "2027-01-02"; },
  ]) {
    const changed = structuredClone(season);
    change(changed);
    assert.equal(reviewedStreamingDates(259909, changed, at), changed);
  }
  assert.equal(reviewedStreamingDates(259910, season, at), season);
  t.mock.timers.setTime(Date.parse("2026-12-26T20:30Z"));
  assert.equal((await current())[8].air_date, "2026-12-25");
  t.mock.timers.setTime(Date.parse("2026-12-28T00:00Z"));
  assert.deepEqual(await current(), season.episodes);
});
