import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { HEADINGS, fixedSleep, load, percentile, report } from "./tool-latency.mjs";

const at = seconds => new Date(Date.UTC(2026, 11, 1, 10, 0, 0) + seconds * 1000).toISOString();
const command = (input, seconds, extra = {}) => ({ type: "command_execution", status: "completed", start: at(0), end: at(seconds), tool: null, input, outlen: 100, ...extra });
const headingsFor = input => HEADINGS.filter(([, pattern]) => pattern.test(input)).map(([name]) => name);

test("percentiles come from the sorted values", () => {
  assert.equal(percentile([], 0.5), 0);
  assert.equal(percentile([5, 1, 3], 0.5), 3);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9), 10);
  assert.equal(percentile([4], 0.99), 4);
});

test("a fixed sleep is three seconds or more outside a loop", () => {
  assert.equal(fixedSleep("sleep 20; curl -s localhost:8081/status"), 20);
  assert.equal(fixedSleep("sleep 1; sleep 2; echo ok"), 0);
  assert.equal(fixedSleep("open app; sleep 12; snapshot; sleep 5; snapshot"), 17);
  assert.equal(fixedSleep("until curl -s localhost; do sleep 5; done"), 0);
});

test("a command is counted under every heading it runs", () => {
  assert.deepEqual(headingsFor("sleep 5; npx tsc --noEmit"), ["sleep (any)", "typecheck (tsc)", "npx (any)"]);
  assert.deepEqual(headingsFor("npm run lint 2>&1 | grep error"), ["lint", "npm run (any)"]);
  assert.deepEqual(headingsFor("rg -n watchlist convex"), ["search (rg, grep -r, find)"]);
  assert.deepEqual(headingsFor("node scripts/dev/check.mjs lib/people.ts"), ["changed-only check"]);
  assert.deepEqual(headingsFor("gh run watch 1 --exit-status"), ["CI watch (gh run watch, pr checks)"]);
});

test("the report totals tool time, leaves out long-running servers and counts the waiting", () => {
  const lines = report([
    command("/bin/zsh -lc 'npx tsc --noEmit'", 8),
    command("npx tsc --noEmit", 12),
    command("sleep 20; curl -s localhost:8081", 21),
    command("npx expo start --port 8081", 3600),
    command("npm run lint", 4, { status: "failed" }),
    { type: "dynamic_tool", status: "completed", start: at(0), end: at(2), tool: "Read", input: null, outlen: null },
    { type: "dynamic_tool", status: "completed", start: at(0), end: null, tool: "Read" },
  ], { top: 12 }).join("\n");
  assert.match(lines, /^6 tool calls, 1\.0 h of tool time, 2026-12-01 to 2026-12-01/);
  assert.match(lines, /shell command +5 +60\.8m/);
  assert.match(lines, /tool: Read +1 +0\.0m +2\.00s/);
  assert.match(lines, /4 shell commands waited on, 0\.0 h \(1 long-running servers left out, 1\.0 h\)/);
  assert.match(lines, /typecheck \(tsc\) +2 +0\.3m +12\.0s/);
  assert.match(lines, /fixed sleeps of 3 s or more: 1 commands, 0\.3m asleep/);
  assert.match(lines, /failed, interrupted or cancelled: 1 commands, 0\.1m/);
  assert.match(lines, /SLOWEST 12 COMMANDS\n +21\.0s comp {2}sleep 20; curl/);
  assert.match(lines, / 8\.00s comp {2}npx tsc --noEmit/, "the shell wrapper is taken off");
  assert.doesNotMatch(report([command("echo private-argument", 30)]).join("\n"), /private-argument/);
  assert.deepEqual(report([]), ["no timed tool calls found"]);
});

test("history is read by project title from a database opened read-only", async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tool-latency-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "state.sqlite");
  const db = new DatabaseSync(file);
  db.exec(`
    create table projection_projects (project_id text, title text, deleted_at text);
    create table orchestration_v2_projection_threads (thread_id text, project_id text);
    create table orchestration_v2_projection_turn_items (thread_id text, type text, status text, payload_json text);
    insert into projection_projects values ('p1', 'ShowTracker', null), ('p2', 'Other', null);
    insert into orchestration_v2_projection_threads values ('t1', 'p1'), ('t2', 'p2');
  `);
  const add = db.prepare("insert into orchestration_v2_projection_turn_items values (?, ?, 'completed', ?)");
  add.run("t1", "command_execution", JSON.stringify({ startedAt: at(0), completedAt: at(9), input: "npx tsc --noEmit", output: "ok" }));
  add.run("t1", "dynamic_tool", JSON.stringify({ startedAt: at(100), completedAt: at(101), toolName: "Read", input: { path: "a" } }));
  add.run("t1", "assistant_message", JSON.stringify({ startedAt: at(0), completedAt: at(50) }));
  add.run("t2", "command_execution", JSON.stringify({ startedAt: at(0), completedAt: at(500), input: "npm ci" }));
  db.close();

  const all = await load(file, "showtracker", null);
  assert.equal(all.threads, 1);
  assert.deepEqual(all.items.map(item => [item.type, item.tool, item.input, item.outlen]), [
    ["command_execution", null, "npx tsc --noEmit", 2], ["dynamic_tool", "Read", null, null],
  ]);
  assert.equal((await load(file, "ShowTracker", at(50))).items.length, 1);
  assert.equal((await load(file, "ShowTracker", null, at(50))).items.length, 1);
  assert.equal((await load(file, "ShowTracker", at(50), at(60))).items.length, 0);
  await assert.rejects(() => load(file, "Missing", null), /no T3 project titled "Missing"\. Projects: Other, ShowTracker/);

  const again = new DatabaseSync(file);
  assert.equal(again.prepare("select count(*) as count from orchestration_v2_projection_turn_items").get().count, 4);
  again.close();
});
