import assert from "node:assert/strict";
import test from "node:test";
import { parsePersonId, castRole, jobRole, groupCredits, newestFirst, plainBio, type Credit } from "./people";
import { rotate, freshFirst, clearRecent, readRecent, rememberBatch } from "./recommendation-rotation";
import { normalizeAniListCredits } from "./api/credits";

test("person links only accept scoped, positive, safe IDs and never a character ID", () => {
  assert.deepEqual(parsePersonId("anilist:staff:95185"), { provider: "anilist", id: 95185 });
  for (const invalid of [
    "tmdb:person:0",
    "tmdb:person:2:3",
    "tvmaze:person:-1",
    "anilist:character:2",
    "tmdb:person:99999999999999999",
  ]) {
    assert.equal(parsePersonId(invalid), null);
  }
  const { cast } = normalizeAniListCredits({
    characters: { edges: [{ node: { id: 3, name: { full: "Frieren" } } }] },
  });
  assert.equal(cast[0].voiceActorId, undefined);
});

test("credits keep multiple roles across pages without conflating movies and TV or duplicating labels", () => {
  const first: Credit = {
    show: { id: "tmdb:7", mediaType: "movie", tmdbId: 7, title: "Film" },
    weight: 4,
    role: "Acting",
    label: "Sam",
  };
  const extra: Credit = { ...first, weight: 9, role: "Directing", label: "Director" };
  const series: Credit = { ...first, show: { ...first.show, mediaType: "tv", firstAired: "2026-04-20" } };
  const works = groupCredits([first, first, extra, series]);
  assert.equal(works.length, 2);
  assert.equal(works[0].weight, 9);
  assert.deepEqual(
    [...works[0].roles],
    [
      ["Acting", ["Sam"]],
      ["Directing", ["Director"]],
    ],
  );
  assert.equal(works.sort(newestFirst)[0].key, "tmdb:tv:7");
});

test("classify only indicated voices, separate appearances, group jobs", () => {
  assert.equal(castRole("Fink (voice) (archive footage)"), "Voice");
  assert.equal(castRole("Self - Guest"), "Appearances");
  assert.equal(castRole("Fink"), "Acting");
  assert.equal(castRole("Fink", true), "Voice");
  assert.equal(jobRole("Director"), "Directing");
  assert.equal(jobRole("Director of Photography"), "Other");
  assert.equal(jobRole("Screenplay"), "Writing");
  assert.equal(jobRole("Executive Producer"), "Production");
});

test("plain biographies remove spoilers, markup and link-only lines", () => {
  assert.equal(
    plainBio("[Website](https://example.org)\n__Actor__ <br>~!plot!~ &amp; writer"),
    "Actor & writer",
  );
  assert.equal(plainBio("Actor ~!hidden"), "Actor");
});

test("tab history stays bounded and scoped, survives reload, and clears on sign out", () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const values = new Map<string, string>();
  try {
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
      getItem: (key: string) => values.get(key),
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    } });
    for (let n = 0; n < 5; n++) rememberBatch("all", readRecent("all"), Array(60).fill(String(n)));
    assert.deepEqual(readRecent("all").map((b) => [b[0], b.length]), [["2", 48], ["3", 48], ["4", 48]]);
    assert.deepEqual(readRecent("anime"), []);
    assert.deepEqual(freshFirst(["4", "3", "1", "2"], readRecent("all"), (id) => id, 0), ["1", "2", "3", "4"]);
    values.set("showtracker.forYou.recent.anime", "[null]");
    assert.deepEqual(readRecent("anime"), []);
    clearRecent();
    assert.equal(values.size, 0);
    Object.defineProperty(globalThis, "sessionStorage", { get() { throw new Error("blocked"); } });
    assert.deepEqual(readRecent("all"), []);
    assert.deepEqual(rememberBatch("tv", [], ["1"]), [["1"]]);
    clearRecent();
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "sessionStorage", descriptor);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  }
});

test("refresh rotates without mutating seeds and recycles the oldest suggestions first", () => {
  const items = ["a", "b", "c", "d"];
  assert.deepEqual(rotate(items, 5), ["b", "c", "d", "a"]);
  assert.deepEqual(rotate([], 1), []);
  assert.deepEqual(
    freshFirst(
      items,
      [
        ["a", "b"],
        ["a", "c"],
      ],
      (x) => x,
      2,
    ),
    ["d", "b", "c", "a"],
  );
  assert.deepEqual(
    freshFirst(["x"], [["x"]], (x) => x, 1),
    ["x"],
  );
  assert.deepEqual(items, ["a", "b", "c", "d"]);
});
