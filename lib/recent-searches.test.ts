import assert from "node:assert/strict";
import test from "node:test";
import { withRecentSearch } from "./recent-searches";

test("recent searches ignore empty queries and promote repeat searches in place", () => {
  const recent = ["The Last of Us", "dark", "Dune"];
  assert.equal(withRecentSearch(recent, "   "), recent);
  assert.equal(withRecentSearch(recent, "The Last of Us"), recent);
  assert.deepEqual(withRecentSearch(recent, "  Dark "), ["Dark", "The Last of Us", "Dune"]);
});

test("only the last five distinct searches remain, with original spelling", () => {
  const queries = ["A", "B", "C", "D", "E", "F", "c", "葬送のフリーレン"];
  assert.deepEqual(queries.reduce(withRecentSearch, [] as string[]), ["葬送のフリーレン", "c", "F", "E", "D"]);
});
