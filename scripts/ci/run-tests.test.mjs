import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { remainingTests } from "./run-tests.mjs";

test("CI covers every unit test once including files without a dedicated npm command", () => {
  const list = (...args) => execFileSync(process.execPath, ["scripts/run-tests.mjs", "--list", ...args],
    { encoding: "utf8" }).trim().split(/\r?\n/);
  const all = list();
  const guards = all.filter(file => file.startsWith("scripts/guardrails/") || file === "scripts/guardrails.test.mjs");
  const watchlist = list("--zone", "home-watchlist");
  const remaining = remainingTests(".");
  assert.ok(watchlist.includes("scripts/release-timing.test.mjs"));
  assert.ok(remaining.includes("scripts/ci/workflows.test.mjs"));
  assert.deepEqual([...guards, ...watchlist, ...remaining].sort(), all);
});
