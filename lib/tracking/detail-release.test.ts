import test from "node:test";
import assert from "node:assert/strict";
import { applySeasonAirtimes, canIncludeInBulk, countEligibleWatched, countsInDetail, datedEpisodes, detailAvailability, localWatchHoldEnd, watchExclusions } from "./detail-release";

const at = Date.parse("2026-12-26T09:25:00Z");
const date = "2026-12-26";
const episode = (n: number, airDate = date) => ({ id: String(n), seasonNumber: 2, episodeNumber: n, airDate });
const timing = { tmdbId: 73223, afterAirtime: true, released: 182,
  slots: [{ season: 2, episode: 13, at }] };

test("bulk exclusions cover the original confirmation and any new hold", () => {
  const atOpen = ["1:7", "2:10"];
  const current = new Set(["1:7", "2:11"]);
  assert.deepEqual([...watchExclusions(atOpen, current)], ["1:7", "2:10", "2:11"]);
  assert.deepEqual([...watchExclusions(atOpen, [])], atOpen);
  assert.equal(watchExclusions([], []).size, 0);
});

test("a moved watch stays out of a local checklist through the last second before its release day", t => {
  const old = process.env.TZ;
  t.after(() => { if (old === undefined) delete process.env.TZ; else process.env.TZ = old; });
  const day = Date.parse("2027-01-03");
  for (const [zone, hours] of [["America/New_York", 5], ["Pacific/Honolulu", 10], ["Europe/Belgrade", 0]] as const) {
    process.env.TZ = zone;
    const end = localWatchHoldEnd({ at: day, dateOnly: true });
    assert.equal(end, day + hours * 3600000);
    assert.equal(localWatchHoldEnd({ at: day }), day, "an exact clock is never shifted");
    const [moved] = applySeasonAirtimes([episode(10, "2027-01-03")], {
      ...timing, postponed: [{ season: 2, episode: 10, date: day }],
    }, day - 1000);
    assert.equal(canIncludeInBulk(moved, new Date(end - 1)), false);
    assert.equal(canIncludeInBulk(moved, new Date(end)), true);
  }
});

test("only eligible watched coordinates complete a bulk action and a delayed hole isn't counted", () => {
  const episodes = Array.from({ length: 52 }, (_, i) => episode(i + 1));
  const watched = new Set(episodes.filter(e => e.episodeNumber !== 51).map(e => "2:" + e.episodeNumber));
  assert.equal(watched.size, 51);
  assert.equal(countEligibleWatched(episodes.slice(0, 51), watched), 50);
  const split = Array.from({ length: 6 }, (_, i) => episode(i + 1, i === 2 ? "2027-01-02" : date));
  assert.deepEqual(datedEpisodes(split, at), [1, 2, 4, 5, 6]);
});

test("confirmed airtime governs progress and bulk actions until the exact instant", () => {
  const [old, next, later] = applySeasonAirtimes(
    [episode(12, "2026-12-19"), episode(13), episode(14, "2027-01-02")], timing);
  const before = new Date(at - 1);
  assert.equal(canIncludeInBulk(old, before), true);
  assert.equal(countsInDetail(next, true, before), false);
  assert.equal(countsInDetail(next, false, before), true);
  assert.equal(canIncludeInBulk(next, before), false);
  assert.equal(canIncludeInBulk(later, before), false);
  assert.deepEqual([old, next, later].filter(e => canIncludeInBulk(e, before)), [old]);
  assert.ok("canMarkEarly" in detailAvailability(next, before));
  assert.match(detailAvailability(next, before).dateLabel, /Airs at/);
  assert.equal(canIncludeInBulk(next, new Date(at)), true);
  assert.equal(detailAvailability(next, new Date(at)).isReleased, true);
  assert.match(detailAvailability(next, new Date(at)).dateLabel, /^Aired at /);
  assert.equal(countsInDetail(next, true, new Date(at)), true);
  assert.equal("canMarkEarly" in detailAvailability(later, before), false);
});

test("old cached dates and a different episode cannot control the checklist", () => {
  const later = [episode(13, "2027-01-02"), episode(14)];
  assert.deepEqual(applySeasonAirtimes(later, timing), later);
  assert.deepEqual(applySeasonAirtimes(later, null), later);
  const stale = episode(13, "2026-12-24");
  const [delayed] = applySeasonAirtimes([stale], timing, at - 1);
  assert.equal(canIncludeInBulk(delayed, new Date(at - 1)), false);
  assert.ok("canMarkEarly" in detailAvailability(delayed, new Date(at - 1)));
  assert.equal(applySeasonAirtimes([stale], timing, at + 1)[0].scheduledAt, undefined);
  const rollover = Date.parse("2026-12-27T01:00:00Z");
  const [held] = applySeasonAirtimes([episode(13)], {
    ...timing, slots: [{ ...timing.slots[0], at: rollover }],
  });
  assert.equal(canIncludeInBulk(held, new Date(rollover - 1)), false);
  assert.equal(canIncludeInBulk(held, new Date(rollover)), true);
});

test("the reviewed Friday finale uses its own clock only with matching calendar and primary identities", () => {
  const air = Date.parse("2027-01-01T08:00:00Z");
  const guide = { ...timing, tmdbId: 259909, released: 19, slots: [{ season: 2, episode: 10, at: air }] };
  const original = { ...episode(10, "2027-01-03"), id: "tmdb-episode:7784673", name: "Now You See Me" };
  const [adjusted] = applySeasonAirtimes([original], guide, air - 1);
  assert.equal(adjusted.scheduledAt, air);
  assert.equal(canIncludeInBulk(adjusted, new Date(air - 1)), false);
  assert.equal(countsInDetail(adjusted, true, new Date(air - 1)), false);
  assert.equal(detailAvailability(adjusted, new Date(air - 1)).isReleased, false);
  assert.equal(canIncludeInBulk(adjusted, new Date(air)), true);
  assert.equal(countsInDetail(adjusted, true, new Date(air)), true);
  assert.equal(applySeasonAirtimes([original], guide, air + 1)[0].scheduledAt, air);
  assert.equal(original.airDate, "2027-01-03");
  const noDate = { ...original, airDate: undefined };
  assert.equal(canIncludeInBulk(applySeasonAirtimes([noDate], guide, air + 1)[0], new Date(air + 1)), false);
  assert.equal(canIncludeInBulk(applySeasonAirtimes([noDate], { ...guide, released: 20 }, air + 1)[0], new Date(air + 1)), true);
  assert.equal(canIncludeInBulk(applySeasonAirtimes([noDate], { ...guide, released: 20 }, air - 1)[0], new Date(air - 1)), false);
  for (const different of [null, { ...guide, slots: [] }, { ...guide, tmdbId: 123 },
    { ...guide, slots: [{ season: 2, episode: 10, at: air + 4 * 3600000 }] }]) {
    assert.deepEqual(applySeasonAirtimes([original], different, air - 1), [original]);
  }
  for (const change of [{ id: "tmdb-episode:99" }, { seasonNumber: 1 }, { episodeNumber: 9 },
    { name: "Replacement" }, { airDate: "2027-01-10" }]) {
    const other = { ...original, ...change };
    assert.deepEqual(applySeasonAirtimes([other], guide, air - 1), [other]);
  }
});

test("a stale open page respects a newly postponed coordinate even after its old clock disappears", () => {
  const nextWeek = Date.parse("2027-01-02");
  const [moved] = applySeasonAirtimes([episode(13)], {
    ...timing, slots: [], postponed: [{ season: 2, episode: 13, date: nextWeek }],
  }, at);
  assert.equal(moved.airDate, "2027-01-02");
  assert.equal(canIncludeInBulk(moved, new Date(at)), false);
  assert.equal(detailAvailability(moved, new Date(at)).isReleased, false);
  assert.equal("canMarkEarly" in detailAvailability(moved, new Date(at)), false);
});

test("a confirmed premiere holds only same-date siblings, including on a partial drop", () => {
  const episodes = Array.from({ length: 6 }, (_, i) => episode(i + 1));
  const show = { ...timing, slots: [{ season: 2, episode: 1, at }] };
  const batch = applySeasonAirtimes(episodes, show);
  assert.ok(batch.every(e => !canIncludeInBulk(e, new Date(at - 1))));
  assert.ok(batch.every(e => canIncludeInBulk(e, new Date(at))));
  const inferred = detailAvailability(batch[1], new Date(at - 1));
  assert.ok("canMarkEarly" in inferred && !inferred.canMarkEarly);
  const staggered = applySeasonAirtimes([episode(1), episode(2)], {
    ...show, slots: [...show.slots, { season: 2, episode: 2, at: at + 3600000 }],
  });
  assert.deepEqual(staggered.filter(e => canIncludeInBulk(e, new Date(at))).map(e => e.episodeNumber), [1]);
  assert.equal(applySeasonAirtimes([episode(1), episode(2, "2027-01-02")], show)[1].scheduledAt, undefined);
  const split = applySeasonAirtimes([episode(1), episode(2), episode(3, "2027-01-02"), episode(4)], show, at - 1);
  assert.deepEqual(split.map(e => e.scheduledAt), [at, at, undefined, at]);
  assert.deepEqual(split.filter(e => canIncludeInBulk(e, new Date(at))).map(e => e.episodeNumber), [1, 2, 4]);
  const tomorrow = at + 86400000;
  const mixed = applySeasonAirtimes([episode(1), episode(2), episode(3, "2026-12-27"), episode(4)], {
    ...show, slots: [{ season: 2, episode: 3, at: tomorrow }, ...show.slots],
  }, at - 1);
  assert.deepEqual(mixed.map(e => e.scheduledAt), [at, at, tomorrow, at]);
  assert.deepEqual(mixed.filter(e => canIncludeInBulk(e, new Date(at - 1))), []);
  assert.deepEqual(mixed.filter(e => canIncludeInBulk(e, new Date(at))).map(e => e.episodeNumber), [1, 2, 4]);
  assert.equal(mixed[1].inferredAirtime, true);
  assert.equal(mixed[2].inferredAirtime, false);
});
