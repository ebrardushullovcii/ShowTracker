#!/usr/bin/env node
// Says which changed files can change what the Home Watchlist shows.
//
//   npm run watchlist:zone                     files changed on this branch (against main) and not yet committed
//   npm run watchlist:zone -- <files...>       just these files
//   npm run watchlist:zone -- --all            the whole zone
//   npm run watchlist:zone -- --json | --strict (exit 1 when the zone is touched)
//
// The zone is computed from imports each time: the Home screen, the Convex modules it queries
// and the ones that mirror or write its data, the VPS schedule jobs, and everything they import.
import { changedSince, defaultBase } from "../dev/check.mjs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { homeWatchlistZone, isTestFile } from "./repo-graph.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const named = args.filter(arg => !arg.startsWith("--"))
  .map(file => relative(root, resolve(file.replaceAll("\\", "/"))).split(sep).join("/"));
const zone = homeWatchlistZone(root);

function changedOnBranch() {
  const { base } = defaultBase(root);
  if (base === "HEAD") return null;
  const { changed, deleted } = changedSince(root, base);
  return [...new Set([...changed, ...deleted])];
}

const changed = args.includes("--all") ? zone.all : named.length ? named : changedOnBranch();
const inZone = new Set(zone.all);
// Keep deletions and new files in critical folders visible even without an import.
const critical = /^(app\/\(tabs\)\/home\/|lib\/tracking\/|convex\/(schedule|watchlist))/;
const touched = (changed ?? []).filter(file => inZone.has(file) || (!isTestFile(file) && critical.test(file)));

if (args.includes("--json")) {
  console.log(JSON.stringify({ touched, zoneSize: zone.all.length, compared: changed !== null, missingEntries: zone.missing }));
} else if (zone.missing.length) {
  console.error(`Home Watchlist zone: entry point(s) moved or missing: ${zone.missing.join(", ")}. Update scripts/guardrails/repo-graph.mjs.`);
} else if (changed === null) {
  console.error("No main branch available for comparison. Supply explicit paths or --all.");
} else if (touched.length === 0) {
  console.log(`Home Watchlist zone: not touched (${changed.length} changed file(s) checked against ${zone.all.length} zone files).`);
} else {
  console.log([
    `Home Watchlist zone: ${touched.length} changed file(s) can change what shows on Home:`,
    ...touched.map((file) => `  ${file}`),
    "Before shipping: the Home tests must pass (npm run test:guardrails runs them), and Home must be",
    "checked in the running app with real data - which shows appear, their counts, and today's releases.",
  ].join("\n"));
}

process.exit(changed === null || zone.missing.length || (args.includes("--strict") && touched.length) ? 1 : 0);
