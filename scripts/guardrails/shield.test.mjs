import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CONTRACT_FILE, compareWithContract, readContract, readPreviousContract, readPublicEndpoints } from "./convex-public-api.mjs";
import { convexReachable, filesUnderOverride, homeWatchlistTests, homeWatchlistZone, listTestFiles, walk } from "./repo-graph.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const packageJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

test("Public Convex functions still honour every caller on record: installed iPhone builds, the widget, the VPS jobs", () => {
  const contract = readContract(root);
  assert.ok(Object.keys(contract.endpoints).length >= 110, "Installed callers are missing from the manifest");
  const endpoints = readPublicEndpoints(root);
  const { breaking, stale } = compareWithContract(contract, endpoints);
  assert.deepEqual(breaking, [], `\n- ${breaking.join("\n- ")}\n`);
  assert.deepEqual(stale, [], `${CONTRACT_FILE} is behind the code (${stale.join("; ")}). Run: npm run convex:api -- --update`);

  // An entry deleted from the contract by hand would make the function free to delete next.
  const previous = readPreviousContract(root);
  if (previous) {
    assert.deepEqual(compareWithContract(previous, endpoints).breaking, [], "Do not edit away installed callers");
    for (const [name, entry] of Object.entries({ ...previous.endpoints, ...previous.sdk })) {
      const callers = (contract.endpoints[name] ?? contract.sdk[name])?.calledBy;
      for (const caller of entry.calledBy) assert.ok(callers?.includes(caller), name + " lost caller " + caller);
    }
  }
});

test("The Home Watchlist zone resolves and includes the core regression tests", () => {
  const zone = homeWatchlistZone(root);
  assert.deepEqual(zone.missing, [], `Home Watchlist entry points moved; update scripts/guardrails/repo-graph.mjs: ${zone.missing.join(", ")}`);
  assert.ok(zone.endpoints.length >= 5, "The Home screen no longer names its Convex queries as api.module.fn");
  const tests = homeWatchlistTests(root);
  for (const required of ["lib/tracking/home-watchlist-visibility.test.ts", "lib/tracking/home-schedule-signal.test.ts", "lib/tracking/home-section-pagination.test.ts"]) {
    assert.ok(tests.includes(required), `${required} must stay among the Home Watchlist tests`);
  }
});

test("check runs the shield and Watchlist suites while EAS keeps its original test stages", () => {
  const { scripts } = packageJson;
  assert.equal(scripts["test:watchlist"], "node scripts/run-tests.mjs --zone home-watchlist");
  const shield = listTestFiles(root).filter(file => file.startsWith("scripts/guardrails/"));
  assert.equal(scripts["test:shield"], "node --test --test-concurrency=1 " + shield.join(" "));
  const stages = scripts.check.split(" && ");
  for (const name of ["test:guardrails", "test:shield", "test:watchlist"]) {
    assert.ok(stages.includes("npm run -s " + name), `npm run check must run ${name}`);
  }

  // Restrict the whole install chain to known leaf commands, including npm's implicit hooks.
  const install = ["lint", "typecheck", "test:guardrails", "test:account-deletion", "test:account-approval"];
  assert.equal(scripts["eas-build-post-install"], install.map(name => "npm run " + name).join(" && "));
  for (const name of ["eas-build-post-install", ...install]) {
    for (const prefix of ["pre", "post"]) assert.equal(scripts[prefix + name], undefined, prefix + name);
  }
  assert.equal(scripts["test:guardrails"], "node --test scripts/guardrails.test.mjs");
  for (const account of ["account-deletion", "account-approval"]) {
    assert.equal(scripts["test:" + account], `node --conditions=import --import tsx --test scripts/${account}.test.mjs`);
  }
  assert.match(scripts.lint, /^eslint [\w.,/ -]+$/);
  for (const command of scripts.typecheck.split(" && ")) assert.match(command, /^tsc [\w./ -]+$/);
});

test("Hooks and library code use react-native Image", () => {
  const files = [...walk(root, "hooks"), ...walk(root, "lib")];
  const bad = files.filter(file => /from\s+["']expo-image["']|require\(["']expo-image["']\)/.test(readFileSync(join(root, file), "utf8")));
  assert.deepEqual(bad, [], `Use react-native Image instead of expo-image: ${bad.join(", ")}`);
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
  assert.deepEqual([...required, ...homeWatchlistTests(root)].filter(file => !home.has(file)), [], "test:watchlist skipped Home tests");
  const linted = (packageJson.scripts.lint ?? "").split(/\s+/);
  for (const dir of ["app", "components", "hooks", "convex", "lib"]) {
    assert.ok(linted.includes(dir), `npm run lint must name ${dir}: with no paths, expo lint only reads app/ and components/`);
  }
});

test("ESLint's rule for Convex-bundled code covers exactly the files Convex bundles", () => {
  const config = createRequire(import.meta.url)("../../.eslintrc.js");
  const override = config.overrides.find((entry) => JSON.stringify(entry.rules["no-restricted-imports"]).includes("@/**"));
  assert.ok(override, "The @/ import rule for Convex-bundled code is gone from .eslintrc.js");
  const bundled = convexReachable(root);
  const expected = ["convex/**/*.ts", ...bundled.filter((file) => file.startsWith("lib/"))];
  assert.deepEqual(
    filesUnderOverride(root, override).sort(), bundled,
    `Set the override's files in .eslintrc.js to:\n${expected.map((file) => `        "${file}",`).join("\n")}\n`,
  );
});
