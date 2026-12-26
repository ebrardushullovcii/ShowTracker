import test from "node:test";
import assert from "node:assert/strict";
import { applySeasonAirtimes, canIncludeInBulk, countEligibleWatched, countsInDetail, datedEpisodes, detailAvailability } from "./detail-release";

const at = Date.parse("2026-12-26T09:25:00Z");
const date = "2026-12-26";
const episode = (n: number, airDate = date) => ({ id: String(n), seasonNumber: 2, episodeNumber: n, airDate });
const timing = { tmdbId: 73223, afterAirtime: true, released: 182,
  slots: [{ season: 2, episode: 13, at }] };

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
