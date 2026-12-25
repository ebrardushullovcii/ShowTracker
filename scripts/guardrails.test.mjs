import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CONTRACT_FILE, compareWithContract, readContract, readPublicEndpoints } from "./guardrails/convex-public-api.mjs";
import { convexReachable, filesUnderOverride, homeWatchlistTests, homeWatchlistZone, listTestFiles } from "./guardrails/repo-graph.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

function walk(dir, exts, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "_generated" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, exts, out);
    else if (exts.includes(extname(full))) out.push(full);
  }
  return out;
}

test("Convex and all lib modules reachable from Convex use relative imports (never @/)", () => {
  const files = convexReachable(root).map(file => join(root, file));
  assert.ok(files.length > 0, "Expected Convex source files");
  const bad = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    if (/(?:import|export)\s+(?:[^'"]*?\s+from\s+)?["']@\//.test(text)) {
      bad.push(file.slice(root.length + 1));
    }
  }
  assert.deepEqual(bad, [], `Convex-bundled files must not use @/ alias: ${bad.join(", ")}`);
});

test("App screens and components use react-native Image (never expo-image) and never call provider APIs directly", () => {
  const uiFiles = [
    ...walk(join(root, "app"), [".ts", ".tsx"]),
    ...walk(join(root, "components"), [".ts", ".tsx"]),
  ];
  // A hook or helper is drawn by a screen all the same, so the image rule follows it there.
  const imageFiles = [...uiFiles, ...walk(join(root, "hooks"), [".ts", ".tsx"]), ...walk(join(root, "lib"), [".ts", ".tsx"])];
  const badImage = [];
  const badProvider = [];
  const providerHostRe = /https?:\/\/(?:api\.themoviedb\.org|graphql\.anilist\.co|api\.tvmaze\.com|api\.jikan\.moe)/i;

  for (const file of imageFiles) {
    const text = readFileSync(file, "utf8");
    if (/from\s+["']expo-image["']|require\(["']expo-image["']\)/.test(text)) badImage.push(file.slice(root.length + 1));
  }
  for (const file of uiFiles) {
    const rel = file.slice(root.length + 1);
    const text = readFileSync(file, "utf8");
    if (providerHostRe.test(text)) badProvider.push(rel);
  }
  assert.deepEqual(badImage, [], `Use react-native Image instead of expo-image: ${badImage.join(", ")}`);
  assert.deepEqual(badProvider, [], `Keep provider API calls behind lib/api/* or Convex actions: ${badProvider.join(", ")}`);
});

test("Card grids redraw a card that only changes position", () => {
  // FlashList keeps what a stable renderItem drew until the item or extraData changes. Spacing and
  // rank badges come from the index, so without extraData they go stale after a search, filter or tab switch.
  const stale = [];
  for (const file of [...walk(join(root, "app"), [".tsx"]), ...walk(join(root, "components"), [".tsx"])]) {
    const text = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
    if (!/getPosterGridCellStyle\(index\b/.test(text)) continue;
    for (const [list] of text.matchAll(/^( *)<FlashList\b[\s\S]*?^\1\/>/gm)) {
      if (/\brenderItem=\{\w+\}/.test(list) && !/\bextraData=/.test(list)) stale.push(file.slice(root.length + 1));
    }
  }
  assert.deepEqual(stale, [], `Pass the list's data as extraData: ${stale.join(", ")}`);
});

test("Exported public Convex queries, mutations, and actions declare explicit args validators", () => {
  const convexFiles = walk(join(root, "convex"), [".ts"]).filter((f) => !f.endsWith(".test.ts"));
  const missingArgs = [];
  const exportFnRe = /export\s+const\s+(\w+)\s*=\s*(query|mutation|action)\(\s*\{([\s\S]*?)handler\s*:/g;
  for (const file of convexFiles) {
    const rel = file.slice(root.length + 1);
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(exportFnRe)) {
      const [, name, kind, beforeHandler] = match;
      if (!/\bargs\s*:/.test(beforeHandler)) {
        missingArgs.push(`${rel}:${name} (${kind})`);
      }
    }
  }
  assert.deepEqual(missingArgs, [], `Public Convex endpoints must declare args: ${missingArgs.join(", ")}`);
});

test("Project does not reintroduce removed project skill packs or skill lockfiles (ADR-0061)", () => {
  for (const forbidden of [".claude/skills", ".codex/skills", ".cursor/rules", ".agents/skills", "skills-lock.json"]) {
    assert.equal(existsSync(join(root, forbidden)), false, `Forbidden guidance artifact present: ${forbidden}`);
  }
});

test("the iPhone tab bar can still be hidden: expo-router draws it with the module metro.config.js swaps in", async () => {
  const file = fileURLToPath(new URL("../node_modules/expo-router/build/native-tabs/NativeBottomTabs/NativeTabsView.js", import.meta.url));
  assert.ok(existsSync(file), "Dependencies are not installed in this checkout (a new worktree starts without node_modules). Run: npm ci --prefer-offline --no-audit --no-fund");
  const source = readFileSync(file, "utf8");
  assert.match(source, /require\("react-native-screens"\)/);
  assert.match(source, /<react_native_screens_1\.BottomTabs[\s>]|react_native_screens_1\.BottomTabs,/);
  const { default: metro } = await import("../metro.config.js");
  const asked = (originModulePath, platform) =>
    metro.resolver.resolveRequest({ originModulePath, resolveRequest: (_context, name) => ({ type: "sourceFile", filePath: name }) }, "react-native-screens", platform).filePath;
  assert.match(asked(file, "ios"), /screens-for-tabs$/);
  assert.equal(asked(file, "android"), "react-native-screens");
  assert.equal(asked(fileURLToPath(new URL("../components/Notice.tsx", import.meta.url)), "ios"), "react-native-screens");
});

// ---- Home Watchlist and the callers this repo cannot see --------------------------------------

test("Public Convex functions still honour every caller on record: installed iPhone builds, the widget, the VPS jobs", () => {
  const contract = readContract(root);
  assert.ok(Object.keys(contract.endpoints).length >= 110, "Installed callers are missing from the manifest");
  const endpoints = readPublicEndpoints(root);
  const { breaking, stale } = compareWithContract(contract, endpoints);
  assert.deepEqual(breaking, [], `\n- ${breaking.join("\n- ")}\n`);
  assert.deepEqual(stale, [], `${CONTRACT_FILE} is behind the code (${stale.join("; ")}). Run: npm run convex:api -- --update`);

  // An entry deleted from the contract by hand would make the function free to delete next.
  for (const base of ["origin/main", "main"]) {
    const shown = spawnSync("git", ["show", `${base}:${CONTRACT_FILE}`], { cwd: root, encoding: "utf8" });
    if (shown.status !== 0) continue; // no git, no such branch, or the branch predates the contract
    const previous = JSON.parse(shown.stdout);
    assert.deepEqual(compareWithContract(previous, endpoints).breaking, [], "Do not edit away installed callers");
    for (const [name, entry] of Object.entries({ ...previous.endpoints, ...previous.sdk })) {
      const callers = (contract.endpoints[name] ?? contract.sdk[name])?.calledBy;
      for (const caller of entry.calledBy) assert.ok(callers?.includes(caller), name + " lost caller " + caller);
    }
    break;
  }
});

test("The Home Watchlist zone resolves, and its tests run with the guardrails", () => {
  const zone = homeWatchlistZone(root);
  assert.deepEqual(zone.missing, [], `Home Watchlist entry points moved; update scripts/guardrails/repo-graph.mjs: ${zone.missing.join(", ")}`);
  assert.ok(zone.endpoints.length >= 5, "The Home screen no longer names its Convex queries as api.module.fn");
  const tests = homeWatchlistTests(root);
  for (const required of ["lib/tracking/home-watchlist-visibility.test.ts", "lib/tracking/home-schedule-signal.test.ts", "lib/tracking/home-section-pagination.test.ts"]) {
    assert.ok(tests.includes(required), `${required} must stay among the Home Watchlist tests`);
  }
  assert.match(packageJson.scripts["test:watchlist"] ?? "", /^node scripts\/run-tests\.mjs --zone home-watchlist$/, "test:watchlist must run the computed Home Watchlist tests");
  assert.match(packageJson.scripts.check, /npm run (?:-s )?test:guardrails\b/);
  assert.match(packageJson.scripts["test:guardrails"] ?? "", /npm run test:watchlist/, "test:guardrails must run the Home Watchlist tests: it is the check every agent and every iOS build runs");
});

test("Every test file is run by `npm test`, and lint reads the folders that decide what Home shows", () => {
  assert.match(packageJson.scripts.test ?? "", /^node scripts\/run-tests\.mjs$/, "`npm test` must discover test files, not list them");
  const listed = zone => {
    const result = spawnSync(process.execPath, ["scripts/run-tests.mjs", ...zone, "--list"], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return new Set(result.stdout.trim().split(/\r?\n/));
  };
  const all = listed([]);
  const home = listed(["--zone", "home-watchlist"]);
  // Independent inventory catches accidentally excluded folders and extensions.
  const git = spawnSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], { cwd: root, encoding: "utf8" });
  const inventory = git.status === 0
    ? git.stdout.split("\0").filter(file => /\.test\.[cm]?[jt]sx?$/.test(file) && existsSync(join(root, file)))
    : listTestFiles(root);
  assert.deepEqual(inventory.filter(file => !all.has(file)), [], "npm test skipped test files");
  const required = inventory.filter(file => /home|watchlist|schedule|release-timing|lib\/tracking\//i.test(file));
  assert.deepEqual([...required, ...homeWatchlistTests(root)].filter(file => !home.has(file)), [], "Guardrails skipped Home tests");
  const linted = (packageJson.scripts.lint ?? "").split(/\s+/);
  for (const dir of ["app", "components", "hooks", "convex", "lib"]) {
    assert.ok(linted.includes(dir), `npm run lint must name ${dir}: with no paths, expo lint only reads app/ and components/`);
  }
});

test("ESLint's rule for Convex-bundled code covers exactly the files Convex bundles", () => {
  const config = createRequire(import.meta.url)("../.eslintrc.js");
  const override = config.overrides.find((entry) => JSON.stringify(entry.rules["no-restricted-imports"]).includes("@/**"));
  assert.ok(override, "The @/ import rule for Convex-bundled code is gone from .eslintrc.js");
  const bundled = convexReachable(root);
  const expected = ["convex/**/*.ts", ...bundled.filter((file) => file.startsWith("lib/"))];
  assert.deepEqual(
    filesUnderOverride(root, override).sort(), bundled,
    `Set the override's files in .eslintrc.js to:\n${expected.map((file) => `        "${file}",`).join("\n")}\n`,
  );
});
