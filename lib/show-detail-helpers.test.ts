import assert from "node:assert/strict";
import test from "node:test";
import {
  createEpisodeAvailabilityLabel,
  getEpisodeAvailabilityLabel,
  isEpisodeReleased,
  isSeasonCompletedWithBackfill,
} from "./show-detail-helpers";

const episode = (episodeNumber: number, seasonNumber = 1) => ({ seasonNumber, episodeNumber });

test("completion matches the original search for every watched and backfilled subset", () => {
  const entries = [episode(1), episode(2), episode(3), episode(1, 2)];
  const subset = (mask: number) => entries.filter((_, i) => mask & (1 << i));
  const key = (e: ReturnType<typeof episode>) => `${e.seasonNumber}:${e.episodeNumber}`;
  for (const released of [[], entries.slice(0, 3), [...entries, entries[0]]]) {
    for (let watched = 0; watched < 16; watched++) {
      const keys = new Set(subset(watched).map(key));
      for (let fill = 0; fill < 16; fill++) {
        const backfill = [...subset(fill), ...subset(fill)];
        for (const target of ["1:3", "2:1", "9:9"]) {
          const expected = released.length > 0 && released.every(e =>
            keys.has(key(e)) || key(e) === target || backfill.some(b =>
              b.seasonNumber === e.seasonNumber && b.episodeNumber === e.episodeNumber));
          assert.equal(isSeasonCompletedWithBackfill(released, target, keys, backfill), expected);
        }
      }
    }
  }
});

test("a thousand released episodes require only one pass over the backfill", () => {
  const released = Array.from({ length: 1000 }, (_, i) => episode(i + 1));
  let reads = 0;
  const fill = released.slice(0, -1).map(e => ({
    seasonNumber: 1, get episodeNumber() { reads++; return e.episodeNumber; },
  }));
  assert.equal(isSeasonCompletedWithBackfill(released, "1:1000", new Set(), fill), true);
  assert.equal(reads, 999);
  assert.equal(isSeasonCompletedWithBackfill(released, "1:1000", new Set(), fill.slice(1)), false);
});

test("only the calendar text is cached as local midnight passes twice", () => {
  const formatter = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
  let calls = 0;
  const label = createEpisodeAvailabilityLabel(day => { calls++; return formatter.format(day); });
  const date = "2026-12-26";
  for (const [now, dateLabel, stateLabel, isReleased] of [
    [new Date(2026, 11, 25, 23, 59, 59), "Airs Dec 26", "Not out yet", false],
    [new Date(2026, 11, 26, 0, 0, 1), "Airs today (Dec 26)", "Out now", true],
    [new Date(2026, 11, 27, 0, 0, 1), "Aired Dec 26", "Released", true],
  ] as const) {
    const actual = label(date, now);
    assert.equal(actual.dateLabel, dateLabel);
    assert.equal(actual.stateLabel, stateLabel);
    assert.equal(actual.isReleased, isReleased);
    assert.equal(isEpisodeReleased(date, now), isReleased);
    // Show Detail's existing formatter includes the year.
    assert.deepEqual(getEpisodeAvailabilityLabel(date, now), {
      ...actual, dateLabel: dateLabel.replace("Dec 26", "Dec 26, 2026"),
    });
  }
  assert.equal(calls, 1);
  label("2026-12-27");
  label("2026-12-27");
  assert.equal(calls, 2);
});

test("unknown dates bypass formatting and the cache evicts its oldest day at 512", () => {
  let calls = 0;
  const label = createEpisodeAvailabilityLabel(day => { calls++; return day.toDateString(); });
  for (const date of [undefined, null, " ", "bad"]) {
    assert.equal(label(date).stateLabel, "Release unknown");
    assert.equal(isEpisodeReleased(date), false);
  }
  assert.equal(calls, 0);
  const date = (day: number) => new Date(2026, 0, day, 12).toISOString();
  for (let i = 1; i <= 513; i++) label(date(i));
  label(date(2));
  assert.equal(calls, 513);
  label(date(1));
  assert.equal(calls, 514);
});
