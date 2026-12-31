import assert from "node:assert/strict";
import test from "node:test";
import { createPageRuns } from "./page-runs";

test("a page the viewer waits for replaces one made out of sight, and its late end changes nothing", () => {
  const runs = createPageRuns();
  const ahead = runs.start("ahead")!;
  assert.equal(runs.waiting(), false, "loading more goes on meanwhile");
  const refresh = runs.start("foreground");
  assert.ok(refresh);
  assert.deepEqual([ahead.signal.aborted, refresh.signal.aborted, runs.waiting()], [true, false, true]);
  ahead.end();
  assert.equal(runs.waiting(), true);
  assert.equal(runs.start("foreground"), null);
  assert.equal(runs.start("ahead", true), null);
  refresh.end();
  assert.equal(runs.waiting(), false);
  assert.ok(runs.start("ahead"));
});

test("one out of sight is only started over for news it does not have", () => {
  const runs = createPageRuns();
  const first = runs.start("ahead")!;
  assert.equal(runs.start("ahead"), null);
  assert.equal(first.signal.aborted, false);
  const second = runs.start("ahead", true)!;
  assert.deepEqual([first.signal.aborted, second.signal.aborted], [true, false]);
  first.end();
  assert.equal(runs.start("ahead"), null, "the second is still running");
  runs.stopAll();
  assert.equal(second.signal.aborted, true);
});
