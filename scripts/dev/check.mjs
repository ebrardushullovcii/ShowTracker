#!/usr/bin/env node
// Inner-loop check: lint, typecheck and test only what the changed files need.
//
//   npm run check:changed                    everything this branch changes (commits since main + uncommitted)
//   npm run check:changed -- lib/people.ts   only these files
//   npm run check:changed -- --base HEAD     only uncommitted changes
//   npm run check:changed -- --list          print the plan, run nothing
//   npm run check:changed -- --all           every lint dir, both TypeScript projects, every test file
//
// It runs one step after another and prints one line per step; a failing step prints the start of
// its output. This is the fast loop while editing. Run npm run check before a PR.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SOURCE_EXT = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".d.ts"];
const PLATFORM = ["", ".ios", ".android", ".native", ".web"];
const TEST_FILE = /\.test\.(ts|tsx|mjs|js)$/;
// `npm run lint` lints these directories and nothing else, so the changed-only lint does the same.
const LINT_DIRS = ["app", "components", "hooks", "convex", "lib"];
const LINT_FILE = /\.(js|jsx|ts|tsx)$/;
// The `include` list of tsconfig.json.
const APP_DIRS = ["app", "components", "constants", "convex", "hooks", "lib", "store", "types"];
const TYPED_FILE = /\.(ts|tsx|js|jsx|json)$/;
// A change to one of these can change the types of everything.
const GLOBAL_FILES = new Set(["tsconfig.json", "convex/tsconfig.json", "nativewind-env.d.ts", "expo-env.d.ts"]);
// These two do the same, but only when the installed packages change: a version bump or a new script does not count.
const PACKAGE_FILES = ["package.json", "package-lock.json"];
// The guardrail tests read sources by building paths, so no import shows what they cover: always run them.
// (Joined, because a quoted repo path would make every test of this file look like it reads the guardrails.)
const ALWAYS_TESTS = [["scripts", "guardrails.test.mjs"].join("/")];
const SHIELD = ["scripts", "guardrails", "shield.test.mjs"].join("/");
const DEFAULT_RUNNERS = { ts: ["tsx", "--test"], mjs: ["node", "--conditions=import", "--import", "tsx", "--test"] };

const posix = file => file.split(path.sep).join("/");
const under = (file, dirs) => dirs.some(dir => file.startsWith(`${dir}/`));

function git(root, args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return result.status === 0 ? result.stdout : null;
}

/** The newest commit this branch shares with main: what `main...HEAD` would diff against. */
export function defaultBase(root) {
  let best = null;
  for (const ref of ["origin/main", "main"]) {
    const base = git(root, ["merge-base", "HEAD", ref])?.trim();
    if (!base) continue;
    const ahead = Number(git(root, ["rev-list", "--count", `${base}..HEAD`])?.trim() ?? Infinity);
    if (!best || ahead < best.ahead) best = { base, ahead };
  }
  return best ?? { base: "HEAD", ahead: 0 };
}

/** Files that differ from `base`, committed or not, plus untracked files. Deleted files are kept apart. */
export function changedSince(root, base) {
  const changed = new Set();
  const deleted = new Set();
  const diff = git(root, ["diff", "--name-status", "--no-renames", "-z", base]);
  if (diff === null) throw new Error(`git cannot diff against ${base}`);
  const parts = diff.split("\0");
  for (let index = 0; index + 1 < parts.length; index += 2) {
    (parts[index] === "D" ? deleted : changed).add(parts[index + 1]);
  }
  for (const file of (git(root, ["ls-files", "--others", "--exclude-standard", "-z"]) ?? "").split("\0")) {
    if (file) changed.add(file);
  }
  return { changed: [...changed].sort(), deleted: [...deleted].sort() };
}

/** The part of package.json or package-lock.json that decides what is installed. */
export function installed(file, text) {
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return text;
  }
  if (file === "package.json") {
    return JSON.stringify(["dependencies", "devDependencies", "peerDependencies", "optionalDependencies", "overrides"].map(key => json[key] ?? null));
  }
  const { "": own, ...packages } = json.packages ?? {};
  return JSON.stringify([packages, own && { ...own, version: null }]);
}

/** Whether package.json or package-lock.json install something different from what `base` installs. */
export function packagesChanged(root, base, touched) {
  return PACKAGE_FILES.filter(file => touched.has(file)).some(file => {
    const before = git(root, ["show", `${base}:${file}`]);
    let after = null;
    try {
      after = readFileSync(path.join(root, file), "utf8");
    } catch {}
    return before === null || after === null || installed(file, before) !== installed(file, after);
  });
}

function isFile(file) {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** The files in the working tree that git tracks or would track. */
export function listFiles(root) {
  const list = args => (git(root, ["ls-files", "-z", ...args]) ?? "").split("\0").filter(Boolean);
  const missing = new Set(list(["--deleted"]));
  return [...new Set([...list([]), ...list(["--others", "--exclude-standard"])])].filter(file => !missing.has(file));
}

/**
 * Every repo file a source file names: imports, requires, and quoted paths that exist (tests read sources as text).
 * `known` is the set of files that count as existing; a deleted file belongs in it so its importers are still found.
 */
export function references(root, file, known = new Set(listFiles(root)), { importsOnly = false } = {}) {
  let text;
  try {
    text = readFileSync(path.join(root, file), "utf8");
  } catch {
    return [];
  }
  const dir = path.posix.dirname(file);
  const found = new Set();
  const add = candidate => {
    const clean = path.posix.normalize(candidate);
    if (clean.startsWith("..") || clean === file) return;
    if (known.has(clean)) found.add(clean);
  };
  const resolve = stem => {
    add(stem);
    for (const platform of PLATFORM) {
      for (const ext of SOURCE_EXT) {
        add(`${stem}${platform}${ext}`);
        add(`${stem}/index${platform}${ext}`);
      }
    }
  };
  const imports = /\bfrom\s*["']([^"']+)["']|\bimport\s*["']([^"']+)["']|\b(?:import|require)\s*\(\s*["']([^"']+)["']/g;
  for (const match of text.matchAll(imports)) {
    const spec = match[1] ?? match[2] ?? match[3];
    if (spec.startsWith("@/")) resolve(spec.slice(2));
    else if (spec.startsWith(".")) resolve(path.posix.join(dir, spec));
  }
  if (importsOnly) return [...found];
  const quotedPaths = /["'`]((?:\.{1,2}\/)*[\w@()[\]-][\w@()[\]./-]*\.(?:tsx?|mjs|cjs|jsx?|json|sh|html|css))["'`]/g;
  for (const match of text.matchAll(quotedPaths)) {
    add(path.posix.join(dir, match[1]));
    if (!match[1].startsWith(".")) add(match[1]);
  }
  return [...found];
}

/** Everything reachable from `entry` through `references`. */
export function closure(root, entry, known = new Set(listFiles(root)), cache = new Map()) {
  const seen = new Set([entry]);
  const queue = [entry];
  while (queue.length) {
    const file = queue.pop();
    if (!cache.has(file)) cache.set(file, references(root, file, known));
    for (const next of cache.get(file)) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen;
}

/** The command each test file is run with, read from the `test:*` scripts in package.json. */
export function testRunners(scripts, tests = []) {
  const runners = new Map();
  for (const command of Object.values(scripts ?? {})) {
    for (const part of command.split("&&")) {
      const words = part.trim().split(/\s+/).map(word => word.replace(/^["']|["']$/g, ""));
      const first = words.findIndex(word => TEST_FILE.test(word));
      if (first < 1 || !words.slice(0, first).includes("--test")) continue;
      const runner = words.slice(0, first).filter(word => !/^--test-concurrency/.test(word));
      if (!["node", "tsx"].includes(runner[0])) continue;
      for (const word of words.slice(first)) {
        if (!TEST_FILE.test(word)) continue;
        const matches = word.includes("*") ? tests.filter(file => path.posix.matchesGlob(file, word)) : [word];
        for (const file of matches) if (!runners.has(file)) runners.set(file, runner);
      }
    }
  }
  return runners;
}

/**
 * What to run for a set of changed files. Pure apart from reading the repo.
 * `packages` says whether a touched package.json or package-lock.json changes what is installed.
 */
export function plan(root, { changed, deleted = [], all = false, packages = true }) {
  const files = listFiles(root);
  const tests = files.filter(file => TEST_FILE.test(file)).sort();
  const touched = new Set([...changed, ...deleted]);
  const known = new Set([...files, ...deleted]);
  const cache = new Map();
  const scripts = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).scripts;
  const runners = testRunners(scripts, tests);
  const runnerFor = file => runners.get(file) ?? DEFAULT_RUNNERS[file.endsWith(".mjs") || file.endsWith(".js") ? "mjs" : "ts"];

  const global = [...touched].some(file => GLOBAL_FILES.has(file) || (packages && PACKAGE_FILES.includes(file)));
  const lint = all || global || touched.has(".eslintrc.js") || touched.has(".eslintignore")
    ? LINT_DIRS.filter(dir => existsSync(path.join(root, dir)))
    : changed.filter(file => under(file, LINT_DIRS) && LINT_FILE.test(file));

  const typed = [...touched].filter(file => TYPED_FILE.test(file));
  const app = all || global || typed.some(file => under(file, APP_DIRS));
  let convex = all || global || typed.some(file => file.startsWith("convex/"));
  if (!convex && typed.length) {
    // Convex also typechecks whatever its functions import from outside convex/.
    const bundled = new Set();
    for (const file of files) {
      if (file.startsWith("convex/") && /\.tsx?$/.test(file) && !file.startsWith("convex/_generated/")) {
        for (const reached of closure(root, file, known, cache)) bundled.add(reached);
      }
    }
    convex = typed.some(file => bundled.has(file));
  }

  const selected = new Set(ALWAYS_TESTS.filter(file => tests.includes(file)));
  // The shield reads the Convex program, UI sources and test inventory dynamically.
  // Keep documentation-only edits out of that compiler pass.
  if (tests.includes(SHIELD) && [...touched].some(file =>
    under(file, LINT_DIRS) || TEST_FILE.test(file) || file === "package.json" || file === ".eslintrc.js"
  )) selected.add(SHIELD);
  for (const test of tests) {
    if (all || global || touched.has(test)) {
      selected.add(test);
      continue;
    }
    const reached = closure(root, test, known, cache);
    if ([...touched].some(file => reached.has(file))) selected.add(test);
  }
  const groups = new Map();
  for (const test of [...selected].sort()) {
    const runner = runnerFor(test);
    const key = runner.join(" ");
    if (!groups.has(key)) groups.set(key, { runner, files: [] });
    groups.get(key).files.push(test);
  }
  return { lint, typecheck: { app, convex }, tests: [...groups.values()], testCount: selected.size, totalTests: tests.length };
}

function nodeCommand(root, tool) {
  const entry = {
    tsc: "node_modules/typescript/bin/tsc",
    eslint: "node_modules/eslint/bin/eslint.js",
    tsx: "node_modules/tsx/dist/cli.mjs",
  }[tool];
  return [process.execPath, path.join(root, entry)];
}

function run(root, command) {
  return new Promise(resolve => {
    const started = Date.now();
    const child = spawn(command[0], command.slice(1), { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    try {
      // Other checkouts share this machine: let interactive work go first.
      os.setPriority(child.pid, 10);
    } catch {}
    let output = "";
    child.stdout.on("data", chunk => (output += chunk));
    child.stderr.on("data", chunk => (output += chunk));
    child.on("error", error => resolve({ code: 1, output: String(error), seconds: (Date.now() - started) / 1000 }));
    child.on("close", code => {
      // Paths relative to the repo are shorter to read and can be passed straight back to this script.
      resolve({ code: code ?? 1, output: output.replaceAll(`${root}${path.sep}`, ""), seconds: (Date.now() - started) / 1000 });
    });
  });
}

function clip(text, limit) {
  const lines = text.trimEnd().split("\n");
  if (lines.length <= limit) return lines.join("\n");
  return `${lines.slice(0, limit).join("\n")}\n… ${lines.length - limit} more lines (--verbose shows all)`;
}

/** The part of a node:test report needed when something failed: the failures, without Node's own stack frames. */
export function failingTests(output) {
  const start = output.indexOf("✖ failing tests:");
  const failures = start === -1 ? output : output.slice(start);
  return failures.split("\n").filter(line => !/^\s+at .*\(?node:internal\//.test(line)).join("\n");
}

async function main(argv) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const options = { all: false, list: false, verbose: false, base: null, files: [] };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--all") options.all = true;
    else if (arg === "--list") options.list = true;
    else if (arg === "--verbose") options.verbose = true;
    else if (arg === "--base") options.base = argv[++index];
    else if (arg === "--help" || arg === "-h") {
      console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 12).map(line => line.replace(/^\/\/ ?/, "")).join("\n"));
      return 0;
    } else if (arg.startsWith("--")) {
      console.error(`unknown option ${arg}`);
      return 2;
    } else options.files.push(posix(path.relative(root, path.resolve(arg))));
  }

  let scope;
  let change;
  let packageBase = options.base ?? "HEAD";
  if (options.all) {
    change = { changed: [], deleted: [] };
    scope = "everything";
  } else if (options.files.length) {
    change = {
      changed: options.files.filter(file => isFile(path.join(root, file))),
      deleted: options.files.filter(file => !isFile(path.join(root, file))),
    };
    scope = `${options.files.length} named file${options.files.length === 1 ? "" : "s"}`;
  } else {
    const base = options.base ? { base: options.base, ahead: null } : defaultBase(root);
    packageBase = base.base;
    change = changedSince(root, base.base);
    const count = change.changed.length + change.deleted.length;
    scope = `${count} changed file${count === 1 ? "" : "s"} since ${options.base ?? `main (${base.ahead} commit${base.ahead === 1 ? "" : "s"} ahead, plus uncommitted)`}`;
    if (!count) {
      console.log(`check:changed: ${scope}. Nothing to check; --all checks everything.`);
      return 0;
    }
  }

  const packages = packagesChanged(root, packageBase, new Set([...change.changed, ...change.deleted]));
  const todo = plan(root, { ...change, all: options.all, packages });
  const projects = [todo.typecheck.app && "app", todo.typecheck.convex && "convex"].filter(Boolean);
  console.log(`check:changed: ${scope}`);
  if (options.list) {
    for (const file of change.changed) console.log(`  changed  ${file}`);
    for (const file of change.deleted) console.log(`  deleted  ${file}`);
    if (packages) console.log("  installed packages changed: checking everything");
    console.log(`  lint       ${todo.lint.length ? todo.lint.join(" ") : "no changed files in linted directories"}`);
    console.log(`  typecheck  ${projects.length ? projects.join(" + ") : "no TypeScript project includes these files"}`);
    for (const group of todo.tests) console.log(`  tests      ${group.runner.join(" ")} ${group.files.join(" ")}`);
    console.log(`  (${todo.testCount} of ${todo.totalTests} test files)`);
    return 0;
  }

  const limit = options.verbose ? Infinity : 40;
  let failed = 0;
  const started = Date.now();
  const report = (ok, step, detail, seconds, output) => {
    console.log(`${ok ? "✓" : "✗"} ${step.padEnd(10)} ${detail}  ${seconds.toFixed(1)}s`);
    if (!ok) {
      failed++;
      console.log(clip(output, limit));
    }
  };

  if (todo.lint.length) {
    const cache = path.join(root, ".expo/cache/eslint/");
    const result = await run(root, [...nodeCommand(root, "eslint"), "--ext", ".js,.jsx,.ts,.tsx", "--cache", "--cache-strategy", "content", "--cache-location", cache, ...todo.lint]);
    const warnings = result.output.match(/(\d+) warnings?\)/)?.[1];
    const detail = `${options.all ? todo.lint.join(" ") : `${todo.lint.length} file${todo.lint.length === 1 ? "" : "s"}`}${warnings ? `, ${warnings} warning${warnings === "1" ? "" : "s"}` : ""}`;
    report(result.code === 0, "lint", detail, result.seconds, result.output);
  } else console.log(`- lint       skipped: nothing changed under ${LINT_DIRS.join("/ or ")}/`);

  if (projects.length) {
    mkdirSync(path.join(root, "node_modules/.cache/tsc"), { recursive: true });
    for (const project of projects) {
      const args = ["--noEmit", "--pretty", "false", "--incremental", "--tsBuildInfoFile", `node_modules/.cache/tsc/${project}.tsbuildinfo`];
      if (project === "convex") args.unshift("-p", "convex/tsconfig.json");
      const result = await run(root, [...nodeCommand(root, "tsc"), ...args]);
      const errors = (result.output.match(/error TS\d+/g) ?? []).length;
      report(result.code === 0, "typecheck", `${project}${errors ? `, ${errors} error${errors === 1 ? "" : "s"}` : ""}`, result.seconds, result.output);
    }
    if (projects.length === 1) console.log(`- typecheck  ${projects[0] === "app" ? "convex" : "app"} skipped: no file it checks changed`);
  } else console.log("- typecheck  skipped: no TypeScript project includes the changed files");

  for (const group of todo.tests) {
    const [tool, ...flags] = group.runner;
    const command = tool === "tsx" ? nodeCommand(root, "tsx") : [process.execPath];
    const result = await run(root, [...command, ...flags, "--test-concurrency=2", "--test-reporter=spec", ...group.files]);
    const pass = result.output.match(/^ℹ pass (\d+)/m)?.[1] ?? "?";
    const fail = result.output.match(/^ℹ fail (\d+)/m)?.[1] ?? "?";
    const detail = `${group.files.length} file${group.files.length === 1 ? "" : "s"}, ${pass} passed${result.code === 0 ? "" : `, ${fail} failed`}`;
    report(result.code === 0, "tests", detail, result.seconds, failingTests(result.output));
    if (options.verbose || result.code !== 0) console.log(`  ${group.files.join(" ")}`);
  }
  console.log(`  ${todo.testCount} of ${todo.totalTests} test files import what changed (guardrails always run)`);

  const total = ((Date.now() - started) / 1000).toFixed(1);
  console.log(failed ? `FAILED: ${failed} step${failed === 1 ? "" : "s"} in ${total}s` : `ok in ${total}s`);
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
