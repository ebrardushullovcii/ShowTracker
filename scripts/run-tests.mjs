#!/usr/bin/env node
// Runs test files found on disk, so a new test cannot be left out of a hand-kept list.
//
//   npm test                    every test file
//   npm run test:watchlist      the tests that exercise Home Watchlist logic
//   node scripts/run-tests.mjs [--zone home-watchlist] [--list] [files...]
//
// One file at a time (--test-concurrency=1): this machine usually has other work running.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homeWatchlistTests, listTestFiles } from "./guardrails/repo-graph.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
if (!args.includes("--list") && !existsSync(join(root, "node_modules", "tsx"))) {
  console.error("Dependencies are not installed in this checkout (a new worktree starts without node_modules).\nRun: npm ci --prefer-offline --no-audit --no-fund");
  process.exit(1);
}

if (args.includes("--check-deps")) process.exit(0);

const zone = args.includes("--zone") ? args[args.indexOf("--zone") + 1] : null;
const named = args.filter((arg, index) => !arg.startsWith("--") && args[index - 1] !== "--zone");

if (zone && zone !== "home-watchlist") {
  console.error(`Unknown zone "${zone}". Known: home-watchlist`);
  process.exit(2);
}
const files = named.length ? named : zone ? homeWatchlistTests(root) : listTestFiles(root);

if (!files.length) {
  console.error("No test files found");
  process.exit(1);
}
if (args.includes("--list")) {
  console.log(files.join("\n"));
  process.exit(0);
}
// The guardrails load metro.config.js as plain CommonJS; everything else needs the TypeScript loader.
const plain = files.filter(file => file.startsWith("scripts/guardrails") && file.endsWith(".mjs"));
const typed = files.filter((file) => !plain.includes(file));
const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;
let failed = false;
for (const [group, loader] of [[plain, []], [typed, ["--conditions=import", "--import", "tsx"]]]) {
  if (!group.length) continue;
  const result = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", ...loader, "--test", "--test-concurrency=1", ...group], { cwd: root, env, stdio: "inherit" });
  failed ||= result.status !== 0;
}
process.exit(failed ? 1 : 0);
