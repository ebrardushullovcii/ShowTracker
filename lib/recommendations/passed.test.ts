import assert from "node:assert/strict";
import test from "node:test";
import { PASSED_LIMIT, decodePassed, encodePassed, notePassed, restingTitles, visitOf } from "./passed";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 22, 15);
const key = "tmdb:tv:48866";

test("a title passed over steps back, longer each time, and then has its full score again", () => {
  const once = notePassed(new Map(), [key, key], NOW);
  assert.deepEqual(once.get(key), { times: 1, at: visitOf(NOW) });
  // Back again within the hour is the same visit.
  assert.deepEqual(notePassed(once, [key], NOW + 60 * 60 * 1000), once);
  const keeps = (passed: ReturnType<typeof notePassed>, days: number) => restingTitles(passed, NOW + days * DAY).get(key) ?? 1;
  assert.ok(keeps(once, 0) < 0.7);
  assert.ok(keeps(once, 2) > keeps(once, 0));
  assert.equal(keeps(once, 7), 1);

  // Opening it is interest, whatever came before.
  assert.equal(notePassed(once, ["tmdb:tv:1"], NOW + DAY, [key]).has(key), false);

  const twice = notePassed(once, [key], NOW + DAY);
  const often = [2, 3, 4, 5, 6].reduce((passed, day) => notePassed(passed, [key], NOW + day * DAY), twice);
  assert.ok(keeps(twice, 1) < keeps(once, 0));
  assert.ok(keeps(often, 6) < keeps(twice, 1));
  assert.ok(keeps(twice, 8) < 1);
  assert.ok(keeps(often, 26) < 1);
  // Never gone: it can always come back when nothing better is left, and on its own in time.
  assert.ok(keeps(often, 6) >= 0.2);
  assert.equal(keeps(often, 60), 1);
});

test("the memory survives being stored, stays small, and lets go of what is long past", () => {
  const passed = new Map([
    ["tmdb:tv:48866", { times: 2, at: visitOf(NOW) }],
    ["tmdb:movie:1170608", { times: 1, at: visitOf(NOW) - 12 }],
    ["anilist:anime:21", { times: 9, at: visitOf(NOW) - 12 }],
    ["jikan:anime:5", { times: 1, at: visitOf(NOW) }],
  ]);
  assert.deepEqual(decodePassed(encodePassed(passed, NOW)), passed);
  assert.equal(encodePassed(passed, NOW + 200 * DAY), "");
  assert.equal(encodePassed(new Map([["show:abc", { times: 1, at: visitOf(NOW) }], ["tmdb:tv:0", { times: 1, at: visitOf(NOW) }]]), NOW), "");
  for (const text of [null, undefined, "", "nonsense", "zz.0:t1", "l0.1:x5,t", ";;"]) assert.equal(decodePassed(text).size, 0);

  const many = new Map(Array.from({ length: 3000 }, (_, i) => [`tmdb:movie:${900_000 + i}`, { times: 1 + (i % 3), at: visitOf(NOW) - (i % 30) }] as const));
  const text = encodePassed(many, NOW);
  assert.ok(text.length < 8000);
  const kept = decodePassed(text);
  assert.equal(kept.size, PASSED_LIMIT);
  assert.ok([...kept.values()].every(({ at }) => at >= visitOf(NOW) - 9), "the newest stay");
});
