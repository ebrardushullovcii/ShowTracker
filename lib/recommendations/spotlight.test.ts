import test from "node:test";
import assert from "node:assert/strict";
import { spotlight } from "./spotlight";
import type { ForYouItem } from "./session";

function pick(key: string, backdropUrl?: string): ForYouItem {
  return {
    key, bucket: "tv", reason: null, sources: 1, score: 1,
    show: { id: key, title: key, mediaType: "tv", posterUrl: "portrait", backdropUrl },
  };
}

test("the first landscape pick is featured once and the rest keep their order", () => {
  const a = pick("a"), b = pick("b", "wide"), c = pick("c", "wide");
  assert.deepEqual(spotlight([a, b, c, { ...b }]), { heroItem: b, gridItems: [a, c] });
  assert.deepEqual(spotlight([b]), { heroItem: b, gridItems: [] });
});

test("only the top five qualify and a poster alone stays in the grid", () => {
  const items = ["a", "b", "c", "d", "e"].map((key) => pick(key));
  const wide = pick("f", "wide");
  assert.equal(spotlight([...items.slice(1), wide]).heroItem, wide);
  items.push(wide);
  assert.deepEqual(spotlight(items), { heroItem: undefined, gridItems: items });
  assert.deepEqual(spotlight([]).gridItems, []);
});
