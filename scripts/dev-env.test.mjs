import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { collectDevEnv } from "./dev-env.mjs";

test("collectDevEnv returns git, tooling, and listener info", async () => {
  const info = await collectDevEnv({ includeSimulators: false });
  assert.ok(info.elapsedMs >= 0);
  assert.ok(info.git && typeof info.git.branch === "string");
  assert.ok(Array.isArray(info.listeners));
  assert.ok(info.tooling.bins.includes("tsc"));
  assert.deepEqual(info.tooling.caches, {
    eslint: existsSync(".expo/cache/eslint"),
    tscApp: existsSync("node_modules/.cache/tsc/app.tsbuildinfo"),
    tscConvex: existsSync("node_modules/.cache/tsc/convex.tsbuildinfo"),
  });
});
