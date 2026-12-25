// The "subject" is a throwaway copy of the repo that the evals are allowed to break.
// The real checkout is only ever read: every mutation, and every command an eval runs,
// happens inside the copy under the OS temp folder.
import { spawnSync } from "node:child_process";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Source, config and agent guidance. App images, the lockfile and build output are
// left behind: no eval reads them.
const SUBJECT_PATHS = [
  "app", "components", "convex", "hooks", "lib", "scripts", "constants", "modules", "plugins", "targets", "tests",
  ".eslintrc.js", ".eslintignore", "AGENTS.md", "package.json", "tsconfig.json", "metro.config.js",
  "babel.config.js", "app.json", "eas.json", "convex.json", "tailwind.config.js", "global.css", "nativewind-env.d.ts",
];

/** Runs a command quietly and at low priority, so a loaded machine barely notices. */
export function run(command, args, { cwd, input, timeoutMs = 180_000 } = {}) {
  const env = { ...process.env, CI: "1", FORCE_COLOR: "0", NO_COLOR: "1", npm_config_loglevel: "silent" };
  // A test runner started from inside another one refuses to run its files.
  delete env.NODE_TEST_CONTEXT;
  const nice = process.platform !== "win32";
  const result = spawnSync(nice ? "nice" : command, nice ? ["-n", "10", command, ...args] : args, {
    cwd, env, input, encoding: "utf8", timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, shell: process.platform === "win32",
  });
  return { code: result.status ?? 1, output: `${result.stdout ?? ""}${result.stderr ?? ""}`, timedOut: result.error?.code === "ETIMEDOUT" };
}

const git = (cwd, ...args) => run("git", args, { cwd });

/**
 * Copies the repo into a temp folder: the working tree as it stands (tracked and new files,
 * nothing ignored), or the tree of `ref` when a past commit is being scored.
 */
export function materializeSubject({ root, ref = null, withDependencies = true }) {
  const dir = mkdtempSync(join(tmpdir(), "showtracker-eval-"));
  if (ref) {
    const present = git(root, "ls-tree", "--name-only", ref).output.split("\n");
    const paths = SUBJECT_PATHS.filter((path) => present.includes(path));
    const archive = spawnSync("git", ["archive", "--format=tar", ref, "--", ...paths], { cwd: root, maxBuffer: 256 * 1024 * 1024 });
    if (archive.status !== 0) throw new Error(`Could not read ${ref}: ${archive.stderr}`);
    const untar = spawnSync("tar", ["-x", "-C", dir], { input: archive.stdout });
    if (untar.status !== 0) throw new Error(`Could not unpack ${ref}: ${untar.stderr}`);
  } else {
    const listed = git(root, "ls-files", "-co", "--exclude-standard", "-z", "--", ...SUBJECT_PATHS).output.split("\0").filter(Boolean);
    for (const file of listed) {
      if (!existsSync(join(root, file))) continue; // deleted but not yet staged
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      cpSync(join(root, file), join(dir, file));
    }
  }
  const subject = new Subject(dir, root, ref);
  if (withDependencies) subject.linkDependencies();
  return subject;
}

export class Subject {
  constructor(dir, realRoot, ref = null) {
    this.dir = dir;
    this.realRoot = realRoot;
    this.ref = ref;
    this.saved = new Map();
  }

  path(file) { return join(this.dir, file); }
  exists(file) { return existsSync(this.path(file)); }
  read(file) { return this.exists(file) ? readFileSync(this.path(file), "utf8") : null; }
  json(file) { const text = this.read(file); return text ? JSON.parse(text) : null; }
  hasDependencies() { return existsSync(join(this.realRoot, "node_modules", ".bin")); }

  linkDependencies() {
    if (this.hasDependencies() && !this.exists("node_modules")) {
      symlinkSync(join(this.realRoot, "node_modules"), this.path("node_modules"), "dir");
    }
  }

  unlinkDependencies() {
    if (this.exists("node_modules")) unlinkSync(this.path("node_modules"));
  }

  /** Rewrites one file in the copy and remembers the original, so `restore()` undoes it. */
  mutate(file, change) {
    const before = this.read(file);
    if (!this.saved.has(file)) this.saved.set(file, before);
    const after = change(before ?? "");
    if (after === before) throw new Error(`Mutation did not change ${file}: the code it targets has moved`);
    mkdirSync(dirname(this.path(file)), { recursive: true });
    writeFileSync(this.path(file), after);
  }

  restore() {
    for (const [file, before] of this.saved) {
      if (before === null) rmSync(this.path(file), { force: true });
      else writeFileSync(this.path(file), before);
    }
    this.saved.clear();
  }

  npm(script, extraArgs = []) {
    return run("npm", ["run", "-s", script, ...(extraArgs.length ? ["--", ...extraArgs] : [])], { cwd: this.dir });
  }

  node(args) { return run(process.execPath, args, { cwd: this.dir }); }

  cleanup() { rmSync(this.dir, { recursive: true, force: true }); }
}
