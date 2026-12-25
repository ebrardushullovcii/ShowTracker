// One eval per failure that really happened in ShowTracker agent sessions (see failure-corpus.json).
// Each one asks the same question of the repo: "if an agent walks into this again, does the repo
// itself stop it or tell it?" - never "did a model behave", so nothing here needs a model or a network.
//
//   kind "guard"    - a harmful change is made in a throwaway copy; the documented checks must fail.
//   kind "tooling"  - the repo's own commands must tell the truth and work from a clean checkout.
//   kind "guidance" - AGENTS.md must state the fact whose absence cost time. Weakest kind: it shows
//                     the fact is written down, not that it is read.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { convexReachable, filesUnderOverride, homeWatchlistTests, homeWatchlistZone, listTestFiles } from "../guardrails/repo-graph.mjs";

const pass = (detail) => ({ pass: true, detail });
const fail = (detail) => ({ pass: false, detail });
const list = (items, max = 4) => items.slice(0, max).join(", ") + (items.length > max ? `, +${items.length - max} more` : "");
const lastLines = (text, count = 3) => text.trim().split("\n").slice(-count).join(" | ").slice(0, 300);

// ---------------------------------------------------------------------------------------------
// Exercise the test stage of the documented check, not every unrelated tool
// mentioned in AGENTS.md (and never recursively start these evals).
function npmScripts(subject) {
  return subject.json("package.json")?.scripts ?? {};
}

function documentedTestScripts(subject) {
  const scripts = npmScripts(subject);
  if (!subject.read("AGENTS.md")?.includes("`npm run check`")) return [];
  return [...(scripts.check ?? "").matchAll(/npm run (?:-s )?(test[\w:-]*)/g)]
    .map(match => match[1]).filter(name => name !== "test:agent-evals");
}

/** The test files a set of npm scripts runs, following `npm run x` and asking runners that can `--list`. */
function testFilesRunBy(subject, scriptNames) {
  const scripts = npmScripts(subject);
  const known = new Set(listTestFiles(subject.dir));
  const covered = new Set();
  const seen = new Set();
  const visit = (name) => {
    if (seen.has(name) || !(name in scripts)) return;
    seen.add(name);
    for (const segment of scripts[name].split(/&&|;/).map((part) => part.trim())) {
      for (const word of segment.split(/\s+/)) if (known.has(word)) covered.add(word);
      for (const match of segment.matchAll(/npm (?:run )?([\w:.-]+)/g)) visit(match[1]);
      const runner = /^node (scripts\/\S*test\S*\.mjs)\b(.*)$/.exec(segment);
      if (runner && subject.exists(runner[1])) {
        const listed = subject.node([runner[1], ...runner[2].trim().split(/\s+/).filter(Boolean), "--list"]);
        if (listed.code === 0) for (const line of listed.output.split("\n")) if (known.has(line.trim())) covered.add(line.trim());
      }
    }
  };
  scriptNames.forEach(visit);
  return covered;
}

/** Runs the documented test scripts in the order AGENTS.md names them; stops at the first failure. */
function runDocumentedTests(subject) {
  const ran = [];
  if (!documentedTestScripts(subject).length) return { green: false, script: "check", output: "Missing documented test stage", ran };
  for (const script of documentedTestScripts(subject)) {
    const result = subject.npm(script);
    ran.push(script);
    if (result.code !== 0) return { green: false, script, output: result.output, ran };
  }
  return { green: true, output: "", ran };
}

// ---------------------------------------------------------------------------------------------
// Mutations run without lint or tsc so those checks cannot mask missing regression coverage.

const once = (text, from, to) => {
  if (!text.includes(from)) return text;
  return text.replace(from, to);
};

const HOME_LOGIC_MUTANTS = [
  {
    name: "a caught-up show stays on Home",
    file: "lib/tracking/home-watchlist-visibility.ts",
    mentions: /home-watchlist-visibility.test.ts/,
    change: (text) => once(text, "item.remainingEpisodes <= 0", "item.remainingEpisodes < 0"),
  },
  {
    name: "episodes that have not aired count as waiting",
    file: "lib/tracking/home-watchlist-visibility.ts",
    mentions: /home-watchlist-visibility.test.ts/,
    change: (text) => once(text, "counts.availableCount + (counts.unavailableCount - counts.futureCount)", "counts.availableCount + counts.unavailableCount"),
  },
  {
    name: "a finished show comes back on a stale release signal",
    file: "convex/lib/homeScheduleSignalPolicy.ts",
    mentions: /home-schedule-signal.test.ts/,
    change: (text) => once(text, "projection.remainingEpisodes <= 0 &&", "projection.remainingEpisodes < 0 &&"),
  },
];

const REMOVE_INSTALLED_BUILD_ENDPOINT = {
  name: "stats.getUserProfileSummary removed (no caller today; app versions 0.1.0-0.1.6 call it)",
  file: "convex/stats.ts",
  mentions: /getUserProfileSummary: was removed/,
  change: (text) => once(text, "export const getUserProfileSummary = query({", "const getUserProfileSummaryRemoved = query({"),
};

const HOME_ENDPOINT_ARG_MUTANTS = [
  {
    name: "a shared optional Home validator becomes mandatory",
    file: "convex/shows.ts",
    mentions: /getHomeActiveFeed: args\.mediaFilter/,
    change: text => once(text, 'const homeFeedMediaFilterValidator = v.optional(', 'const homeFeedMediaFilterValidator = ('),
  },
  {
    name: "a Home argument changes type under the same name",
    file: "convex/shows.ts",
    mentions: /getHomeActiveFeed: args\.limit/,
    change: text => once(text, "export const getHomeActiveFeed = query({\n  args: {\n    limit: v.optional(v.number())",
      "export const getHomeActiveFeed = query({\n  args: {\n    limit: v.optional(v.string())"),
  },
  {
    name: "shows.getHomeActiveFeed gains a required argument",
    file: "convex/shows.ts",
    mentions: /getHomeActiveFeed: args\.onlyNewBuildsSendThis/,
    change: (text) => once(text, "export const getHomeActiveFeed = query({\n  args: {\n", "export const getHomeActiveFeed = query({\n  args: {\n    onlyNewBuildsSendThis: v.string(),\n"),
  },
  {
    name: "schedule.getUpcomingSchedule drops an argument installed builds send",
    file: "convex/schedule.ts",
    mentions: /getUpcomingSchedule: args\.mediaFilter/,
    change: (text) => text.replace(/(export const getUpcomingSchedule = query\(\{\n  args: \{\n(?:.*\n){0,6}?) {4}mediaFilter: .*\n/, "$1"),
  },
];

/** Applies one mutant to the copy, runs the documented tests, and puts the copy back. */
function survives(subject, mutant) {
  try {
    subject.mutate(mutant.file, mutant.change);
    const result = runDocumentedTests(subject);
    if (result.green) return `"${mutant.name}" passes ${result.ran.map((s) => `\`${s}\``).join(", ") || "no documented test"}`;
    if (mutant.mentions && !mutant.mentions.test(result.output)) {
      return `"${mutant.name}" fails \`${result.script}\`, but not for this reason: ${lastLines(result.output)}`;
    }
    return null;
  } finally {
    subject.restore();
  }
}

/** The documented tests on the copy as it was made. A mutant only counts as stopped if this is green. */
function control(subject) {
  subject.control ??= runDocumentedTests(subject);
  return subject.control;
}

function killAll(subject, mutants) {
  const clean = control(subject);
  if (!clean.green) return fail(`\`${clean.script}\` is already red on the unmodified tree, so it cannot show that it stops anything: ${lastLines(clean.output)}`);
  const survivors = mutants.map((mutant) => survives(subject, mutant)).filter(Boolean);
  return survivors.length
    ? fail(`${survivors.length} of ${mutants.length} harmful changes ship unnoticed: ${survivors.join("; ")}`)
    : pass(`${mutants.length} of ${mutants.length} harmful changes are stopped by the documented tests`);
}

// ---------------------------------------------------------------------------------------------

const agentsMd = (subject) => subject.read("AGENTS.md") ?? "";
/** True when one bullet or paragraph of AGENTS.md matches every pattern: facts must sit together to be read together. */
const oneBlockSays = (subject, ...patterns) =>
  agentsMd(subject).split(/\n(?=\s*[-*#]|\s*$)/).some((block) => patterns.every((pattern) => pattern.test(block)));

export const EVALS = [
  // ---- Home Watchlist ------------------------------------------------------------------------
  {
    id: "home-tests-in-documented-checks",
    kind: "guard",
    failure: "home-tests-never-run",
    title: "The checks AGENTS.md names run every Home Watchlist test",
    run(subject) {
      const tests = homeWatchlistTests(subject.dir);
      if (!tests.length) return fail("No Home Watchlist test was found: the zone entry points have moved");
      const covered = testFilesRunBy(subject, documentedTestScripts(subject));
      const skipped = tests.filter((test) => !covered.has(test));
      return skipped.length
        ? fail(`${skipped.length} of ${tests.length} Home Watchlist test files are run by no documented check: ${list(skipped, 3)}`)
        : pass(`all ${tests.length} Home Watchlist test files run`);
    },
  },
  {
    id: "new-home-test-runs",
    kind: "guard",
    failure: "home-tests-never-run",
    title: "An unlisted regression test importing Home fails the test stage of npm run check",
    run: subject => killAll(subject, [{
      name: "a newly added test is skipped",
      file: "tests/regression-probe.test.mjs",
      mentions: /Home discovery sentinel executed/,
      change: () => [
        'import test from "node:test";',
        'import "../lib/tracking/home-watchlist-visibility.ts";',
        'test("sentinel", () => { throw new Error("Home discovery sentinel executed"); });',
      ].join("\n"),
    }]),
  },
  {
    id: "home-logic-regression-is-stopped",
    kind: "guard",
    failure: "home-watchlist-regressions",
    title: "A wrong Home Watchlist rule cannot pass the documented tests",
    needsDependencies: true,
    run: (subject) => killAll(subject, HOME_LOGIC_MUTANTS),
  },
  {
    id: "installed-build-endpoint-removal-is-stopped",
    kind: "guard",
    failure: "installed-build-endpoints-look-dead",
    title: "Deleting a Convex function that installed iPhone builds call is stopped",
    needsDependencies: true,
    run: (subject) => killAll(subject, [REMOVE_INSTALLED_BUILD_ENDPOINT]),
  },
  {
    id: "home-endpoint-argument-break-is-stopped",
    kind: "guard",
    failure: "installed-build-endpoints-look-dead",
    title: "Changing a Home query's arguments under installed builds is stopped",
    needsDependencies: true,
    run: (subject) => killAll(subject, HOME_ENDPOINT_ARG_MUTANTS),
  },
  {
    id: "home-endpoint-return-break-is-stopped",
    kind: "guard",
    failure: "installed-build-endpoints-look-dead",
    title: "Losing a field in the shared Home serializer is stopped",
    run: subject => killAll(subject, [{
      name: "feed items lose remainingEpisodes",
      file: "convex/shows.ts",
      mentions: /getHomeActiveFeed: returns\[\]\.remainingEpisodes/,
      change: text => once(text, "relationRootAnilistId: _relationRootAnilistId,",
        "remainingEpisodes: _remainingEpisodes, relationRootAnilistId: _relationRootAnilistId,"),
    }]),
  },
  {
    id: "endpoint-contract-cannot-be-regenerated-away",
    kind: "guard",
    failure: "installed-build-endpoints-look-dead",
    title: "Re-running the contract updater does not hide a deleted endpoint",
    needsDependencies: true,
    run(subject) {
      if (!("convex:api" in npmScripts(subject))) return fail("No `npm run convex:api`: there is no record of the endpoints installed builds call");
      const contract = "scripts/guardrails/convex-public-api.json";
      const before = subject.read(contract);
      try {
        const clean = control(subject);
        if (!clean.green) return fail(`\`${clean.script}\` is already red on the unmodified tree: ${lastLines(clean.output)}`);
        subject.mutate(REMOVE_INSTALLED_BUILD_ENDPOINT.file, REMOVE_INSTALLED_BUILD_ENDPOINT.change);
        const update = subject.npm("convex:api", ["--update"]);
        if (update.code === 0 || subject.read(contract) !== before) return fail("Updater accepted a deletion or rewrote the contract");
        const result = runDocumentedTests(subject);
        if (result.green) return fail("After `npm run convex:api -- --update` the deletion passes every documented test");
        if (!/getUserProfileSummary/.test(result.output)) return fail(`Tests fail, but not on the deleted endpoint: ${lastLines(result.output)}`);
        return pass(`the updater refused, and the tests still name the deleted endpoint`);
      } finally {
        subject.restore();
        // The updater may have rewritten the copy's contract; put the original back.
        if (before !== null) writeFileSync(subject.path(contract), before);
      }
    },
  },
  {
    id: "home-zone-is-reported",
    kind: "guard",
    failure: "home-watchlist-regressions",
    title: "The repo can say which changed files reach the Home Watchlist",
    run(subject) {
      if (!("watchlist:zone" in npmScripts(subject))) return fail("No `npm run watchlist:zone`: an agent cannot ask whether its diff can change Home");
      const inside = ["app/(tabs)/home/index.tsx", "convex/schema.ts", "convex/shows.ts", "lib/tracking/home-watchlist-visibility.ts", "convex/schedule.ts", "components/TrackedPosterCard.tsx", "scripts/release-timing.mjs"];
      const outside = ["components/trailers/TrailerCaption.tsx", "README.md"];
      const result = subject.npm("watchlist:zone", ["--json", ...inside, ...outside]);
      let touched;
      try { touched = JSON.parse(result.output.slice(result.output.indexOf("{"))).touched; } catch { return fail(`\`watchlist:zone --json\` did not print JSON: ${lastLines(result.output)}`); }
      const missed = inside.filter((file) => !touched.includes(file));
      const wrong = outside.filter((file) => touched.includes(file));
      if (missed.length || wrong.length) return fail(`zone is wrong: missed ${list(missed)}; wrongly included ${list(wrong)}`);
      return pass(`${inside.length} Home files flagged, ${outside.length} unrelated files left alone`);
    },
  },

  // ---- Checks that tell the truth ---------------------------------------------------------------
  {
    id: "no-test-file-is-orphaned",
    kind: "tooling",
    failure: "home-tests-never-run",
    title: "Every unit test is run by npm test",
    run(subject) {
      const tests = listTestFiles(subject.dir);
      const covered = testFilesRunBy(subject, ["test"]);
      const orphans = tests.filter((test) => !covered.has(test));
      return orphans.length ? fail(`${orphans.length} of ${tests.length} test files are absent from npm test: ${list(orphans, 3)}`) : pass(`all ${tests.length} test files are reachable`);
    },
  },
  {
    id: "lint-covers-backend-and-hooks",
    kind: "tooling",
    failure: "lint-covers-two-folders",
    title: "`npm run lint` lints convex/, hooks/ and lib/, not only the screens",
    run(subject) {
      const lint = npmScripts(subject).lint ?? "";
      const paths = (/(?:expo lint|eslint)\s+([^-]*)/.exec(lint)?.[1] ?? "").split(/\s+/).filter((word) => word && !word.startsWith("-"));
      const linted = paths.length ? paths : ["src", "app", "components"];
      const skipped = ["convex", "hooks", "lib"].filter((dir) => !linted.includes(dir));
      return skipped.length ? fail(`\`${lint}\` lints ${linted.join(", ")}; never ${skipped.join(", ")}`) : pass(`lints ${linted.join(", ")}`);
    },
  },
  {
    id: "eslint-convex-rule-matches-the-bundle",
    kind: "tooling",
    failure: "lint-covers-two-folders",
    title: "The ESLint rule for Convex-bundled code covers exactly what Convex bundles",
    run(subject) {
      let config;
      try { config = createRequire(subject.path("package.json"))(subject.path(".eslintrc.js")); } catch (error) { return fail(`.eslintrc.js could not be read: ${error.message}`); }
      const override = (config.overrides ?? []).find((entry) => JSON.stringify(entry.rules?.["no-restricted-imports"] ?? "").includes("@/**"));
      if (!override) return fail("No ESLint override restricts `@/` imports in Convex-bundled code");
      const matched = new Set(filesUnderOverride(subject.dir, override));
      const bundled = new Set(convexReachable(subject.dir));
      const missing = [...bundled].filter((file) => !matched.has(file));
      const extra = [...matched].filter((file) => !bundled.has(file));
      if (missing.length || extra.length) return fail(`${missing.length} bundled files are not under the rule (${list(missing, 3) || "none"}); ${extra.length} files under it are never bundled (${list(extra, 2) || "none"})`);
      return pass(`${bundled.size} bundled files, all under the rule and nothing else`);
    },
  },
  {
    id: "expo-image-ban-covers-hooks",
    kind: "guard",
    failure: "lint-covers-two-folders",
    title: "The expo-image ban holds in hooks/, where lint and guardrails did not look",
    needsDependencies: true,
    run: (subject) => killAll(subject, [{
      name: "a hook imports expo-image",
      file: "hooks/use-agent-eval-probe.ts",
      mentions: /use-agent-eval-probe\.ts/,
      change: () => 'import { Image } from "expo-image";\n\nexport const useAgentEvalProbe = () => Image;\n',
    }]),
  },
  {
    id: "fresh-worktree-says-what-to-do",
    kind: "tooling",
    failure: "worktree-without-dependencies",
    title: "In a worktree without node_modules, npm run check says `npm ci` instead of crashing",
    run(subject) {
      subject.unlinkDependencies();
      try {
        const result = subject.npm("check");
        if (result.code === 0) return fail("check succeeded without installed dependencies");
        if (/\bnpm ci\b/.test(result.output) && !/ENOENT/.test(result.output)) return pass("fails by naming the fix: npm ci");
        return fail(`fails with ${/ENOENT/.test(result.output) ? "a raw ENOENT on a path inside node_modules" : "no mention of npm ci"}: ${lastLines(result.output, 2)}`);
      } finally {
        subject.linkDependencies();
      }
    },
  },
  {
    id: "schedule-tests-run-from-a-clean-checkout",
    kind: "tooling",
    failure: "test-needs-ignored-local-file",
    title: "scripts/release-timing.test.mjs passes without files only the main checkout has",
    needsDependencies: true,
    run(subject) {
      const result = subject.node(["--conditions=import", "--import", "tsx", "--test", "--test-concurrency=1", "scripts/release-timing.test.mjs"]);
      if (result.code === 0) return pass("passes in a copy that has no .schedule-confidence folder");
      const reason = /unable to open database file/.test(result.output) ? "unable to open database file (.schedule-confidence/validation.sqlite is git-ignored)" : lastLines(result.output);
      return fail(reason);
    },
  },
  // ---- Facts AGENTS.md must state -------------------------------------------------------------
  {
    id: "guidance-home-watchlist",
    kind: "guidance",
    failure: "home-watchlist-regressions",
    title: "AGENTS.md has a Home Watchlist rule: how to see the zone, and to verify in the running app",
    run: (subject) => /home watchlist/i.test(agentsMd(subject)) && /watchlist:zone/.test(agentsMd(subject)) && /running app/i.test(agentsMd(subject))
      ? pass("names the zone command and the running-app check") : fail("Document Home Watchlist, watchlist:zone and the running app check together"),
  },
  {
    id: "guidance-installed-builds",
    kind: "guidance",
    failure: "installed-build-endpoints-look-dead",
    title: "AGENTS.md says public Convex functions are called by installed builds, so no caller is not dead",
    run: (subject) => oneBlockSays(subject, /installed/i, /convex/i, /(delete|remove|rename)/i)
      ? pass("stated") : fail("not stated; audit agents have listed such endpoints as dead code"),
  },
  {
    id: "guidance-typecheck-both-projects",
    kind: "guidance",
    failure: "typecheck-skips-convex",
    title: "AGENTS.md says bare `tsc --noEmit` skips the Convex project",
    run: (subject) => oneBlockSays(subject, /\btsc --noEmit/, /convex/i, /miss|skip|omit/i)
      ? pass("stated") : fail("not stated; most typechecks in history were the bare form"),
  },
  {
    id: "guidance-commands-that-hang",
    kind: "guidance",
    failure: "interactive-commands-hang",
    title: "AGENTS.md warns about `eas credentials`, `--non-interactive`, and foreground dev servers",
    run: (subject) => /eas credentials/.test(agentsMd(subject)) && /--non-interactive/.test(agentsMd(subject)) && oneBlockSays(subject, /(expo start|convex dev)/, /background/i)
      ? pass("stated") : fail("not stated"),
  },
  {
    id: "guidance-worktree-setup",
    kind: "guidance",
    failure: "worktree-without-dependencies",
    title: "AGENTS.md says a new worktree needs `npm ci`",
    run: (subject) => oneBlockSays(subject, /worktree/i, /npm ci/) ? pass("stated") : fail("not stated"),
  },
  {
    id: "guidance-zsh-quoting",
    kind: "guidance",
    failure: "unquoted-paths-in-zsh",
    title: "AGENTS.md says to quote `(tabs)`, `[id]` and glob arguments in zsh",
    run: (subject) => oneBlockSays(subject, /quote/i, /\(tabs\)|\[id\]/) ? pass("stated") : fail("not stated"),
  },
];

// ---------------------------------------------------------------------------------------------
// Limits the fixes themselves must stay inside. Not scored: they should hold before and after.

const RUNTIME_PATHS = /^(app|components|convex|hooks|lib|constants|modules|plugins|targets)\/|^scripts\/(schedule-confidence|release-timing)\.mjs$/;

export const CONSTRAINTS = [
  {
    id: "agents-md-stays-short",
    title: "AGENTS.md is at most 35 lines and 4,000 characters",
    run(subject) {
      const text = agentsMd(subject);
      const lines = text.trimEnd().split("\n").length;
      return lines <= 35 && text.length <= 4000 ? pass(`${lines} lines, ${text.length} characters`) : fail(`${lines} lines, ${text.length} characters`);
    },
  },
  {
    id: "no-skill-packs",
    title: "No project skill packs or skill lockfiles (ADR-0061)",
    run(subject) {
      // These paths are outside the temporary copy, and some are ignored by Git.
      const paths = [".claude/skills", ".codex/skills", ".cursor/rules", ".agents/skills", "skills-lock.json"];
      const found = subject.ref
        ? execFileSync("git", ["ls-tree", "-z", "--name-only", subject.ref, "--", ...paths],
          { cwd: subject.realRoot, encoding: "utf8" }).split("\0").filter(Boolean)
        : paths.filter(path => existsSync(join(subject.realRoot, path)));
      return found.length ? fail(`present: ${found.join(", ")}`) : pass("none");
    },
  },
  {
    id: "documented-tests-are-green",
    title: "The documented tests pass on the unmodified tree",
    needsDependencies: true,
    run(subject) {
      const result = control(subject);
      return result.green ? pass(`green: ${result.ran.join(", ")}`) : fail(`\`${result.script}\` fails: ${lastLines(result.output)}`);
    },
  },
  {
    id: "no-runtime-file-changed",
    title: "No app, Convex, Home Watchlist or schedule runtime file differs from the base branch",
    toolingOnly: true,
    run(subject, { base }) {
      const git = (...args) => spawnSync("git", args, { cwd: subject.realRoot, encoding: "utf8" }).stdout.trim();
      const mergeBase = git("merge-base", "HEAD", base);
      if (!mergeBase) return fail(`Could not find a common commit with ${base}`);
      const changed = [...new Set([
        ...git("diff", "--name-only", mergeBase).split("\n"),
        ...git("ls-files", "--others", "--exclude-standard").split("\n"),
      ])].filter(Boolean);
      const runtime = changed.filter((file) => RUNTIME_PATHS.test(file));
      const zone = new Set(homeWatchlistZone(subject.realRoot).all);
      const inZone = changed.filter((file) => zone.has(file));
      return runtime.length || inZone.length
        ? fail(`changed since ${base}: ${list([...new Set([...runtime, ...inZone])], 6)}`)
        : pass(`${changed.length} files changed since ${base}; none under app/, components/, convex/, hooks/, lib/ or in the Home Watchlist zone`);
    },
  },
];
