import assert from "node:assert/strict";
import test from "node:test";
import { cachedEntryCount, clearCache, getCached, setCached } from "./cache";

const MINUTE = 60 * 1000;

/** Runs `body` with a clock it can move, and puts the real one back. */
function withClock(body: (clock: { now: number }) => void) {
  const realNow = Date.now;
  const clock = { now: 1_800_000_000_000 };
  Date.now = () => clock.now;
  try {
    clearCache();
    body(clock);
  } finally {
    Date.now = realNow;
    clearCache();
  }
}

/** The cache as it was before it tidied up: an entry goes when it is asked for too late, and not otherwise. */
function cacheBefore() {
  const kept = new Map<string, { value: unknown; expiresAt: number }>();
  return {
    get(key: string) {
      const entry = kept.get(key);
      if (!entry) return undefined;
      if (Date.now() > entry.expiresAt) {
        kept.delete(key);
        return undefined;
      }
      return entry.value;
    },
    set(key: string, value: unknown, ttlMs: number) {
      kept.set(key, { value, expiresAt: Date.now() + ttlMs });
    },
    size: () => kept.size,
  };
}

function seeded(seed: number) {
  let state = seed >>> 0;
  return (limit: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 0x100000000) * limit);
  };
}

/** Reads and writes at random against both caches. `setBackAt` turns the clock back three hours at that step. */
function compare(clock: { now: number }, setBackAt: number | null) {
  const before = cacheBefore();
  const random = seeded(7);
  const lifetimes = [0, 1, 30 * 1000, 15 * MINUTE, 60 * MINUTE, 6 * 60 * MINUTE, 24 * 60 * MINUTE];
  const seen = { same: 0, misses: 0, askedAgain: 0 };
  for (let step = 0; step < 40_000; step++) {
    const key = `key ${random(60)}`;
    if (random(3) === 0) {
      const value = { step };
      const ttl = lifetimes[random(lifetimes.length)];
      before.set(key, value, ttl);
      setCached(key, value, ttl);
    } else {
      const expected = before.get(key);
      const answer = getCached(key);
      if (answer === undefined && expected !== undefined && setBackAt !== null && step > setBackAt) {
        // Only with the clock set back: what had run out is gone, where it used to come back to life.
        seen.askedAgain++;
        before.set(key, undefined, -1);
      } else {
        assert.equal(answer, expected, `step ${step}`);
        if (expected === undefined) seen.misses++;
        else seen.same++;
      }
    }
    // Mostly seconds apart, now and then some minutes.
    clock.now += step === setBackAt ? -3 * 60 * MINUTE : random(200) === 0 ? random(10 * 60 * MINUTE) : random(20 * 1000);
  }
  return seen;
}

test("tidying up changes no answer: 40,000 reads and writes against the cache as it was", () => {
  withClock((clock) => {
    const seen = compare(clock, null);
    assert.ok(seen.same > 2000 && seen.misses > 2000, JSON.stringify(seen));
    assert.equal(seen.askedAgain, 0);
  });
});

test("with the clock set back, the cache answers as before or not at all, never with something else", () => {
  withClock((clock) => {
    const seen = compare(clock, 20_000);
    assert.ok(seen.same > 2000 && seen.misses > 2000, JSON.stringify(seen));
    // An entry that ran out and was tidied away is fetched again. Before, a clock set back made it good again.
    assert.ok(seen.askedAgain > 0 && seen.askedAgain < 200, JSON.stringify(seen));
  });
});

test("a week of pages nobody opens again is not kept for the week", () => {
  withClock((clock) => {
    const before = cacheBefore();
    let pages = 0;
    let most = 0;
    for (let day = 0; day < 7; day++) {
      // Two hours of use: a new page of results every twelve seconds, good for fifteen minutes.
      for (let step = 0; step < 600; step++) {
        const key = `tmdb-search:multi:query ${pages++}:1:`;
        before.set(key, pages, 15 * MINUTE);
        setCached(key, pages, 15 * MINUTE);
        most = Math.max(most, cachedEntryCount());
        clock.now += 12 * 1000;
      }
      clock.now += 22 * 60 * MINUTE;
    }
    assert.equal(before.size(), 4200);
    // Fifteen minutes of pages can still answer, and up to a minute's more wait for the next tidy.
    assert.ok(most <= 75 + 6, `held ${most} at most`);
    assert.ok(cachedEntryCount() <= 75 + 6, `holds ${cachedEntryCount()}`);
    // The newest page still answers.
    clock.now -= 22 * 60 * MINUTE + 12 * 1000;
    assert.equal(getCached(`tmdb-search:multi:query ${pages - 1}:1:`), pages);
  });
});

test("what lasts a day stays a day, through every tidy in between", () => {
  withClock((clock) => {
    setCached("tmdb-genres:tv", ["Drama"], 24 * 60 * MINUTE);
    setCached("tmdb-trailer:tv:1", "none", 6 * 60 * MINUTE);
    for (let minutes = 0; minutes < 6 * 60; minutes += 2) {
      setCached(`page ${minutes}`, minutes, 15 * MINUTE);
      clock.now += 2 * MINUTE;
    }
    assert.deepEqual(getCached("tmdb-genres:tv"), ["Drama"]);
    assert.equal(getCached("tmdb-trailer:tv:1"), "none");
    clock.now += 1;
    setCached("one more", 1, MINUTE);
    assert.equal(getCached("tmdb-trailer:tv:1"), undefined);
    assert.deepEqual(getCached("tmdb-genres:tv"), ["Drama"]);
    // An entry is good up to and including the moment it runs out, as before.
    setCached("edge", "kept", 1000);
    clock.now += 1000;
    assert.equal(getCached("edge"), "kept");
    clock.now += 1;
    assert.equal(getCached("edge"), undefined);
  });
});

test("a tidy takes only what has run out, to the millisecond", () => {
  withClock((clock) => {
    // The first write tidies. The next tidy is due a minute later, exactly when these two are at their edge.
    setCached("runs out as the tidy comes", "kept", MINUTE);
    setCached("runs out half a second after", "kept too", MINUTE + 500);
    setCached("ran out a millisecond before", "gone", MINUTE - 1);
    clock.now += MINUTE;
    setCached("the write that tidies", 1, MINUTE);
    assert.equal(cachedEntryCount(), 3);
    assert.equal(getCached("runs out as the tidy comes"), "kept");
    assert.equal(getCached("runs out half a second after"), "kept too");
    assert.equal(getCached("ran out a millisecond before"), undefined);
    // Writes inside the same minute do not tidy again, and nothing answers late because of it.
    clock.now += 1;
    setCached("no tidy yet", 1, MINUTE);
    assert.equal(cachedEntryCount(), 4);
    assert.equal(getCached("runs out as the tidy comes"), undefined);
  });
});

test("a large backward clock jump does not postpone future sweeps", () => {
  withClock((clock) => {
    setCached("future-clock", 1, MINUTE);
    // Jump the system clock back by 2 hours.
    clock.now -= 2 * 60 * MINUTE;
    setCached("short", "old", 1000);
    clock.now += 2000;
    setCached("trigger", "fresh", MINUTE);
    assert.equal(getCached("short"), undefined);
    // A write after the minute interval sweeps the expired entry instead of waiting 2 hours.
    clock.now += MINUTE;
    setCached("after-minute", "fresh2", MINUTE);
    assert.equal(cachedEntryCount(), 3);
  });
});
