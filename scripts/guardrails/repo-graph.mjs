// Share Metro resolution with check:changed. Walk the filesystem so this also works
// in source archives without git, including EAS build workers and eval copies.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, posix } from "node:path";
import { references } from "../dev/check.mjs";

const SKIPPED_DIRS = new Set(["node_modules", "_generated", "dist", "ios", "android", "artifacts", "coverage", "web-build", "tvtimejson", "backups", "backup-export"]);
const SOURCE_EXTS = [".ts", ".tsx", ".mjs", ".js", ".jsx", ".cjs", ".mts", ".cts"];

export function walk(root, dir, exts = SOURCE_EXTS, out = []) {
  const start = join(root, dir);
  if (!existsSync(start)) return out;
  for (const entry of readdirSync(start, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
    const rel = dir ? dir + "/" + entry.name : entry.name;
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) walk(root, rel, exts, out);
    } else if (exts.includes(extname(rel))) out.push(rel);
  }
  return out;
}

function graph(root) {
  const known = new Set(walk(root, ""));
  const cache = new Map();
  return function closure(entries) {
    const seen = new Set(entries.filter(file => known.has(file)));
    const queue = [...seen];
    while (queue.length) {
      const file = queue.pop();
      if (!cache.has(file)) cache.set(file, references(root, file, known, { importsOnly: true }));
      for (const next of cache.get(file)) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    return [...seen].sort();
  };
}

export const isTestFile = file => /\.test\.[cm]?[jt]sx?$/.test(file);

/** Files under an ESLint override: matched by `files`, not by `excludedFiles`. */
export function filesUnderOverride(root, override) {
  const include = [override.files].flat();
  const exclude = [override.excludedFiles ?? []].flat();
  return ["app", "components", "convex", "hooks", "lib"].flatMap((dir) => walk(root, dir, [".ts", ".tsx"]))
    .filter((file) => include.some(pattern => posix.matchesGlob(file, pattern)) && !exclude.some(pattern => posix.matchesGlob(file, pattern)));
}

export function listTestFiles(root) {
  return walk(root, "").filter(isTestFile).sort();
}

/** Files the Convex bundler pulls in: everything under convex/ plus whatever it imports. */
export function convexReachable(root) {
  return graph(root)(walk(root, "convex", [".ts", ".tsx"]));
}

// The Home Watchlist is drawn by one screen. Everything else in the zone is derived from it.
export const HOME_SCREEN = "app/(tabs)/home/index.tsx";
const HOME_CLIENT_ENTRIES = [HOME_SCREEN, "app/(tabs)/home/_layout.tsx"];
// Convex modules that mirror or write what Home reads, beyond the ones the screen calls itself.
const HOME_SERVER_EXTRAS = ["shows", "schedule", "watchlistWidget", "watchlistPush", "scheduleConfidence", "crons", "schema", "scheduleCacheIndex", "watchedEpisodeRanges"];
// VPS jobs that write the schedule and release counts Home is built from.
const HOME_OPS_ENTRIES = ["scripts/schedule-confidence.mjs", "scripts/release-timing.mjs"];

export function homeWatchlistZone(root, closure = graph(root)) {
  const missing = [...HOME_CLIENT_ENTRIES, ...HOME_OPS_ENTRIES].filter((file) => !existsSync(join(root, file)));
  const screen = existsSync(join(root, HOME_SCREEN)) ? readFileSync(join(root, HOME_SCREEN), "utf8") : "";
  const endpoints = [...new Set([...screen.matchAll(/\bapi\.(\w+)\.(\w+)/g)].map((m) => `${m[1]}.${m[2]}`))].sort();
  const modules = [...new Set([...endpoints.map((name) => name.split(".")[0]), ...HOME_SERVER_EXTRAS])];
  const serverEntries = modules.map((name) => `convex/${name}.ts`);
  missing.push(...serverEntries.filter((file) => !existsSync(join(root, file))));

  const client = closure(walk(root, "app/(tabs)/home").filter(file => !isTestFile(file)));
  const writers = walk(root, "convex").filter(file => /^convex\/(schedule|watchlist)/.test(file) && !isTestFile(file));
  const server = closure([...serverEntries, ...writers]).filter(file => !isTestFile(file));
  const ops = closure(HOME_OPS_ENTRIES).filter((file) => !isTestFile(file));
  const all = [...new Set([...client, ...server, ...ops, ...walk(root, "lib/tracking").filter(file => !isTestFile(file))])].sort();
  return { client, server, ops, all, endpoints, missing };
}

// Include named tests and the entire tracking folder even when they use stubs,
// source inspection or a new helper that Home has not started importing yet.
export function homeWatchlistTests(root) {
  const closure = graph(root);
  // Exclude incidental imports such as a shared colour or generic image helper.
  const zone = new Set(homeWatchlistZone(root, closure).all.filter(file =>
    /^(convex|scripts|lib\/tracking|app\/\(tabs\)\/home)\//.test(file) || /watchlist|schedule|watching-with-others/i.test(file)));
  return listTestFiles(root).filter(test =>
    /^(lib\/tracking|app\/\(tabs\)\/home)\//.test(test)
    || /home|watchlist|schedule|release-timing/i.test(test)
    || closure([test]).some(file => zone.has(file)));
}
