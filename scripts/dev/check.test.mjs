import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { changedSince, closure, failingTests, installed, packagesChanged, plan, references, testRunners } from "./check.mjs";

// Spelled in two parts: a quoted repo path in a test file counts as that test reading the file.
const GUARDRAILS = ["scripts", "guardrails.test.mjs"].join("/");
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function fixture(t, files) {
  const root = mkdtempSync(path.join(os.tmpdir(), "check-changed-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  };
  for (const [file, text] of Object.entries(files)) write(file, text);
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "start");
  return { root, write, git };
}

const base = {
  "package.json": JSON.stringify({
    scripts: {
      "test:guardrails": `node --test ${GUARDRAILS}`,
      "test:lib": "tsx --test lib/fixture-math.test.ts lib/fixture-other.test.ts",
      "test:io": "node --conditions=import --import tsx --test scripts/fixture-io.test.mjs",
      "test:ui": "playwright test scripts/fixture-ui.spec.mjs",
    },
  }),
  "README.md": "docs\n",
  "app/fixture-screen.tsx": 'import { Card } from "@/components/FixtureCard";\nexport default Card;\n',
  "components/FixtureCard.tsx": 'import { add } from "@/lib/fixture-math";\nexport const Card = add;\n',
  "components/FixtureCard.web.tsx": "export const Card = 1;\n",
  "lib/fixture-math.ts": 'import { unit } from "./fixture-unit";\nexport const add = unit;\n',
  "lib/fixture-unit.ts": "export const unit = 1;\n",
  "lib/fixture-other.ts": "export const other = 2;\n",
  "lib/fixture-server.ts": "export const server = 3;\n",
  "lib/fixture-math.test.ts": 'import { add } from "./fixture-math";\n',
  "lib/fixture-other.test.ts": 'import { other } from "./fixture-other.ts";\n',
  "lib/fixture-unlisted.test.ts": 'const m = await import("./fixture-other");\n',
  "convex/fixtureFn.ts": 'import { server } from "../lib/fixture-server";\nexport const fn = server;\n',
  "convex/_generated/fixture.ts": 'import "../../lib/fixture-other";\n',
  "scripts/fixture-tool.mjs": "export const tool = 1;\n",
  "scripts/fixture-io.test.mjs": 'import { fn } from "../convex/fixtureFn.ts";\n',
  [GUARDRAILS]: 'import { readFileSync } from "node:fs";\n',
  "scripts/fixture-text.test.mjs": 'const source = read("components/FixtureCard.tsx");\nconst sibling = read("./fixture-tool.mjs");\n',
};

test("references follow relative, aliased, dynamic and platform imports, and quoted repo paths", t => {
  const { root } = fixture(t, base);
  assert.deepEqual(references(root, "lib/fixture-math.ts"), ["lib/fixture-unit.ts"]);
  assert.deepEqual(references(root, "app/fixture-screen.tsx").sort(), ["components/FixtureCard.tsx", "components/FixtureCard.web.tsx"]);
  assert.deepEqual(references(root, "lib/fixture-unlisted.test.ts"), ["lib/fixture-other.ts"]);
  assert.deepEqual(references(root, "scripts/fixture-text.test.mjs").sort(), ["components/FixtureCard.tsx", "scripts/fixture-tool.mjs"]);
  assert.deepEqual(references(root, "missing.ts"), []);
  assert.deepEqual([...closure(root, "app/fixture-screen.tsx")].sort(), [
    "app/fixture-screen.tsx", "components/FixtureCard.tsx", "components/FixtureCard.web.tsx", "lib/fixture-math.ts", "lib/fixture-unit.ts",
  ]);
});

test("each test file runs with the command its npm script uses", () => {
  const runners = testRunners(JSON.parse(base["package.json"]).scripts);
  assert.deepEqual(runners.get("lib/fixture-math.test.ts"), ["tsx", "--test"]);
  assert.deepEqual(runners.get("scripts/fixture-io.test.mjs"), ["node", "--conditions=import", "--import", "tsx", "--test"]);
  assert.deepEqual(runners.get(GUARDRAILS), ["node", "--test"]);
  assert.equal(runners.has("scripts/fixture-ui.spec.mjs"), false);
  const glob = testRunners({ dev: 'node --test --test-concurrency=2 "scripts/dev/*.test.mjs"' }, ["scripts/dev/sample.test.mjs"]);
  assert.deepEqual(glob.get("scripts/dev/sample.test.mjs"), ["node", "--test"]);
});

test("a change selects the lint files, TypeScript projects and tests that depend on it", t => {
  const { root } = fixture(t, base);
  const tests = todo => todo.tests.flatMap(group => group.files).sort();

  const leaf = plan(root, { changed: ["lib/fixture-unit.ts"] });
  assert.deepEqual(leaf.lint, ["lib/fixture-unit.ts"]);
  assert.deepEqual(leaf.typecheck, { app: true, convex: false });
  // scripts/fixture-text.test.mjs reads components/FixtureCard.tsx as text, and Card imports lib/fixture-math: selected to be safe.
  assert.deepEqual(tests(leaf), ["lib/fixture-math.test.ts", GUARDRAILS, "scripts/fixture-text.test.mjs"].sort());
  assert.deepEqual(leaf.tests.find(group => group.files.includes("lib/fixture-math.test.ts")).runner, ["tsx", "--test"]);

  const screen = plan(root, { changed: ["components/FixtureCard.tsx"] });
  assert.deepEqual(screen.lint, ["components/FixtureCard.tsx"]);
  assert.deepEqual(screen.typecheck, { app: true, convex: false });
  assert.deepEqual(tests(screen), [GUARDRAILS, "scripts/fixture-text.test.mjs"].sort());

  const bundled = plan(root, { changed: ["lib/fixture-server.ts"] });
  assert.deepEqual(bundled.typecheck, { app: true, convex: true });
  assert.deepEqual(tests(bundled), [GUARDRAILS, "scripts/fixture-io.test.mjs"].sort());

  // convex/_generated is not checked by the Convex project, so what only it imports stays app-only.
  const unlisted = plan(root, { changed: ["lib/fixture-other.ts"] });
  assert.deepEqual(unlisted.typecheck, { app: true, convex: false });
  assert.deepEqual(tests(unlisted), ["lib/fixture-other.test.ts", "lib/fixture-unlisted.test.ts", GUARDRAILS].sort());
  assert.deepEqual(unlisted.tests.find(group => group.files.includes("lib/fixture-unlisted.test.ts")).runner, ["tsx", "--test"]);

  const docs = plan(root, { changed: ["README.md", "scripts/fixture-tool.mjs"] });
  assert.deepEqual(docs.lint, []);
  assert.deepEqual(docs.typecheck, { app: false, convex: false });
  assert.deepEqual(tests(docs), [GUARDRAILS, "scripts/fixture-text.test.mjs"].sort());

  const removed = plan(root, { changed: [], deleted: ["lib/fixture-unit.ts"] });
  assert.deepEqual(removed.typecheck, { app: true, convex: false });
  assert.deepEqual(tests(removed), ["lib/fixture-math.test.ts", GUARDRAILS, "scripts/fixture-text.test.mjs"].sort());

  for (const everything of [plan(root, { changed: ["package.json"] }), plan(root, { changed: [], all: true })]) {
    assert.deepEqual(everything.typecheck, { app: true, convex: true });
    assert.equal(everything.testCount, everything.totalTests);
    assert.equal(everything.totalTests, 6);
  }
  assert.deepEqual(plan(root, { changed: [], all: true }).lint, ["app", "components", "convex", "lib"]);
  assert.deepEqual(plan(root, { changed: [".eslintignore"] }).lint, ["app", "components", "convex", "lib"]);

  const scriptOnly = plan(root, { changed: ["package.json"], packages: false });
  assert.deepEqual(scriptOnly.typecheck, { app: false, convex: false });
  assert.deepEqual(tests(scriptOnly), [GUARDRAILS].sort());
});

test("package.json and its lock file count as a change to everything only when what is installed changes", t => {
  const lock = version => JSON.stringify({ version, packages: { "": { version, dependencies: { a: "1" } }, "node_modules/a": { version: "1.0.0" } } });
  assert.equal(installed("package-lock.json", lock("1.0.0")), installed("package-lock.json", lock("1.0.1")));
  assert.notEqual(installed("package-lock.json", lock("1.0.0")), installed("package-lock.json", lock("1.0.0").replace('"1.0.0"}}', '"1.0.1"}}')));
  assert.equal(installed("package.json", "not json"), "not json");

  const { root, write } = fixture(t, { ...base, "package.json": JSON.stringify({ version: "1.0.0", scripts: {}, dependencies: { a: "1" } }) });
  const touched = new Set(["package.json"]);
  assert.equal(packagesChanged(root, "HEAD", touched), false);
  write("package.json", JSON.stringify({ version: "1.0.1", scripts: { check: "x" }, dependencies: { a: "1" } }));
  assert.equal(packagesChanged(root, "HEAD", touched), false);
  write("package.json", JSON.stringify({ version: "1.0.1", scripts: {}, dependencies: { a: "2" } }));
  assert.equal(packagesChanged(root, "HEAD", touched), true);
  assert.equal(packagesChanged(root, "HEAD", new Set(["README.md"])), false);
  assert.equal(packagesChanged(root, "HEAD", new Set(["package-lock.json"])), true, "a lock file with no earlier version");
});

test("changed files are the commits since the base plus uncommitted, untracked and deleted files", t => {
  const { root, write, git } = fixture(t, base);
  git("checkout", "-q", "-b", "work");
  write("lib/fixture-unit.ts", "export const unit = 2;\n");
  git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-q", "-am", "committed");
  write("lib/fixture-other.ts", "export const other = 3;\n");
  write("lib/new file.ts", "export {};\n");
  rmSync(path.join(root, "README.md"));
  assert.deepEqual(changedSince(root, "main"), { changed: ["lib/fixture-other.ts", "lib/fixture-unit.ts", "lib/new file.ts"], deleted: ["README.md"] });
  assert.deepEqual(changedSince(root, "HEAD"), { changed: ["lib/fixture-other.ts", "lib/new file.ts"], deleted: ["README.md"] });
  assert.throws(() => changedSince(root, "no-such-ref"), /cannot diff/);
});

test("a failing test report keeps the failure and drops Node's own stack frames", () => {
  const report = "✔ fine (1ms)\n✖ failing tests:\n\n✖ broke (2ms)\n  Error: no\n      at mine (/repo/lib/a.test.ts:3:1)\n      at Test.run (node:internal/test_runner/test:1447:25)\n      at async node:internal/test_runner/harness:1:1\n";
  assert.equal(failingTests(report), "✖ failing tests:\n\n✖ broke (2ms)\n  Error: no\n      at mine (/repo/lib/a.test.ts:3:1)\n");
  assert.equal(failingTests("no summary"), "no summary");
});

test("in this repo, the watchlist visibility rules always bring their own tests along", { skip: !existsSync(path.join(repo, "lib/tracking/home-watchlist-visibility.ts")) }, () => {
  const todo = plan(repo, { changed: ["lib/tracking/home-watchlist-visibility.ts"] });
  const tests = todo.tests.flatMap(group => group.files);
  assert.ok(tests.includes("lib/tracking/home-watchlist-visibility.test.ts"));
  assert.ok(tests.includes(GUARDRAILS));
  const shield = ["scripts", "guardrails", "shield.test.mjs"].join("/");
  assert.deepEqual(todo.tests.find(group => group.files.includes(shield)).runner, ["node", "--test"]);
  assert.ok(!plan(repo, { changed: ["README.md"] }).tests.some(group => group.files.includes(shield)));
  assert.deepEqual(todo.typecheck, { app: true, convex: true });
});
