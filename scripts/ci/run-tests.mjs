#!/usr/bin/env node
// Use the same discovery and loaders as npm test. Run the three mandatory check suites
// under their own names, then run every remaining file, including tests with no npm script.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { homeWatchlistTests, listTestFiles } from "../guardrails/repo-graph.mjs";

const guardSuites = ["test:guardrails", "test:shield"];

export function remainingTests(root) {
  const { scripts } = JSON.parse(readFileSync(`${root}/package.json`, "utf8"));
  const covered = new Set([
    ...guardSuites.flatMap(name => scripts[name].split(/\s+/)),
    ...homeWatchlistTests(root),
  ]);
  return listTestFiles(root).filter(file => !covered.has(file));
}

function main() {
  const remaining = remainingTests(".");
  const steps = ["schedule-confidence:validate", ...guardSuites, "test:watchlist"].map(name =>
    [name, "npm", ["run", "--silent", name]]);
  if (remaining.length) steps.push([`${remaining.length} remaining test files`, process.execPath,
    ["scripts/run-tests.mjs", ...remaining]]);

  for (const [name, command, args] of steps) {
    console.log(`::group::${name}`);
    const result = spawnSync(command, args, { stdio: "inherit" });
    console.log("::endgroup::");
    if (result.status !== 0) {
      console.error(`::error::${name} failed`, result.error ?? "");
      process.exitCode = 1;
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
