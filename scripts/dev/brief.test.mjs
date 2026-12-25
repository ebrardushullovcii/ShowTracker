import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { brief, fields, get, locate, matches, parseArgs, parseJson } from "./brief.mjs";

const script = fileURLToPath(new URL("./brief.mjs", import.meta.url));
const shows = Array.from({ length: 12 }, (_, index) => ({
  _id: `k57aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa${index}`,
  title: index === 3 ? "Severance" : `Show ${index}`,
  status: index % 3 === 0 ? "paused" : "watching",
  next: index % 4 === 0 ? null : { season: 1, episode: index, airDate: `2026-12-${10 + index}` },
  episodes: Array.from({ length: index % 5 }, (_, episode) => ({ episode, overview: "x".repeat(400) })),
  ...(index === 1 ? { rating: 9 } : {}),
}));

test("JSON is found whole, one value per line, or after log lines", () => {
  assert.deepEqual(parseJson(' {"a":1} '), { a: 1 });
  assert.deepEqual(parseJson('{"a":1}\n{"a":2}\n'), [{ a: 1 }, { a: 2 }]);
  assert.deepEqual(parseJson('npm notice something\n[\n {"a":1}\n]\n'), [{ a: 1 }]);
  assert.equal(parseJson("null"), null);
  assert.equal(parseJson("Error: no"), undefined);
  assert.equal(parseJson("  "), undefined);
});

test("each field is described by type, by its few values, and by how often it is missing", () => {
  const described = fields(shows);
  assert.equal(described[0], "_id string", "ids that start alike are still different values");
  assert.equal(described[2], 'status "paused"×4 "watching"×8');
  assert.equal(described[3], "next null×3|object(3)");
  assert.equal(described[4], "episodes list(0–4)");
  assert.equal(described[5], "rating number (missing in 11)");
});

test("rows are the result, the only list of objects in it, or the list at a path", () => {
  assert.equal(locate(shows).rows, shows);
  assert.deepEqual(locate({ page: shows, isDone: true, ids: [1, 2] }), { rows: shows, at: "page" });
  assert.deepEqual(locate({ a: shows, b: shows }), { rows: null, at: null });
  assert.equal(locate({ a: { b: shows } }, "a.b").rows, shows);
  assert.match(locate({ a: 1 }, "a").error, /nothing to list at a: it is number/);
  assert.equal(get({ a: { b: [{ c: 5 }] } }, "a.b.0.c"), 5);
  assert.equal(get({ a: null }, "a.b"), undefined);
});

test("rows can be searched by field or as a whole, any case, and every search must match", () => {
  assert.equal(shows.filter(row => matches(row, ["title=severance"])).length, 1);
  assert.equal(shows.filter(row => matches(row, ["SEVERANCE"])).length, 1);
  assert.equal(shows.filter(row => matches(row, ["status=paused", "next.season=1"])).length, 3);
  assert.equal(shows.filter(row => matches(row, ["missing.field=x"])).length, 0);
});

test("a list is summarised in a few lines however large it is", () => {
  const text = JSON.stringify(shows);
  const lines = brief(shows, { bytes: text.length });
  assert.match(lines[0], /^12 rows, \d+\.\d KB$/);
  assert.match(lines[1], /^fields: _id string · title string · status/);
  assert.equal(lines[2], "first 5 of 12:");
  assert.equal(lines.length, 8);
  assert.deepEqual(JSON.parse(lines[3]), { _id: shows[0]._id, title: "Show 0", status: "paused", next: null, episodes: "[0 items]" });
  assert.ok(lines.join("\n").length < text.length / 10, "at least ten times smaller than the result");

  assert.deepEqual(brief(shows, { find: ["title=severance"], pick: ["title", "next.airDate", "episodes"] }).slice(-2), [
    "the row:", '{"title":"Severance","next.airDate":"2026-12-13","episodes":"[3 items]"}',
  ]);
  assert.deepEqual(brief(shows, { find: ["status=paused"], count: true }), ["12 rows", '4 of 12 match "status=paused"']);
  assert.deepEqual(JSON.parse(brief(shows, { rows: 1, full: true }).at(-1)), shows[0]);
  assert.equal(brief({ page: shows, isDone: false, continueCursor: "abc" }, { count: true })[0], '12 rows at .page; also isDone: false, continueCursor: "abc"');
  assert.deepEqual(brief(shows, { find: ["nothing like this"] }), ["12 rows", '0 of 12 match "nothing like this"']);
});

test("a result that is not a list is shown field by field, or as it is", () => {
  assert.deepEqual(brief({ ok: true, policy: { mode: "approval", admins: 2 }, ids: [1, 2, 3] }), [
    "object with 3 fields", "  ok: true", '  policy: "{2 fields}"  mode: "approval", admins: 2', '  ids: "[3 items]"',
  ]);
  assert.deepEqual(brief(42), ["number: 42"]);
  assert.deepEqual(brief(null), ["null: null"]);
  assert.deepEqual(brief({ a: 1 }, { at: "a" }), ["nothing to list at a: it is number"]);
});

test("options come first, and what follows --run or --data goes to the Convex CLI as typed", () => {
  const run = parseArgs(["--pick", "title,status", "--find", "a=b", "--rows", "2", "--run", "--prod", "--identity", '{"subject":"u"}', "shows:getLibrary", "{}"]);
  assert.deepEqual(run.command, ["run", "--prod", "--identity", '{"subject":"u"}', "shows:getLibrary", "{}"]);
  assert.deepEqual([run.pick, run.find, run.rows], [["title", "status"], ["a=b"], 2]);
  assert.deepEqual(parseArgs(["--data", "userShows", "--limit", "5"]).command, ["data", "userShows", "--limit", "5", "--format", "jsonArray"]);
  assert.deepEqual(parseArgs(["--data", "userShows", "--format", "jsonLines"]).command, ["data", "userShows", "--format", "jsonLines"]);
  assert.equal(parseArgs(["--count"]).command, null);
  for (const bad of [["--run"], ["--run", "shows:x", "--push"], ["--run", "--watch", "shows:x"], ["--rows", "x"], ["--pick"], ["--nope", "1"]]) {
    assert.throws(() => parseArgs(bad), Error, bad.join(" "));
  }
});

test("the command line reads standard input, can keep the whole result, and says when there is no JSON", t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "brief-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = path.join(dir, "all.json");
  const input = JSON.stringify(shows);
  const ok = spawnSync(process.execPath, [script, "--rows", "1", "--save", saved], { input, encoding: "utf8" });
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /^12 rows, .*\nfields: .*\nfirst 1 of 12:\n\{.*\}\ncomplete result in .*all\.json\n$/);
  assert.equal(readFileSync(saved, "utf8"), input);

  const large = spawnSync(process.execPath, [script, "--count"], {
    input: JSON.stringify(Array(20).fill(shows).flat()), encoding: "utf8",
  });
  assert.equal(large.status, 0, large.stderr);
  assert.match(large.stdout, /^240 rows,/);

  const none = spawnSync(process.execPath, [script], { input: "Error: not logged in\n", encoding: "utf8" });
  assert.equal(none.status, 1);
  assert.match(none.stdout, /^not JSON \(1 line, 21 B\):\nError: not logged in\n$/);

  const bad = spawnSync(process.execPath, [script, "--run", "shows:x", "--push"], { encoding: "utf8" });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /without pushing/);
});
