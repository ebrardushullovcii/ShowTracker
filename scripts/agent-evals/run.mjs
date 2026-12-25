#!/usr/bin/env node
// Scores the repo against the failures in failure-corpus.json. Free, local, no network, no model.
//
//   node scripts/agent-evals/run.mjs                 score the working tree
//   node scripts/agent-evals/run.mjs --ref <commit>  score a past commit with today's evals
//   node scripts/agent-evals/run.mjs --only <id>     run one eval (repeatable)
//   node scripts/agent-evals/run.mjs --json <file>   also write the results as JSON
//   node scripts/agent-evals/run.mjs --tooling-only  also require that no runtime file changed (--base <ref>, default main)
//   node scripts/agent-evals/run.mjs --list          list the evals and the failure each one encodes
//
// Exit code 0 only when every eval passes and every constraint holds.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CONSTRAINTS, EVALS } from "./evals.mjs";
import { materializeSubject } from "./subject.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const values = (name) => args.flatMap((arg, index) => (arg === name && args[index + 1] ? [args[index + 1]] : []));

const corpus = JSON.parse(readFileSync(join(here, "failure-corpus.json"), "utf8"));
const failures = new Map(corpus.failures.map((failure) => [failure.id, failure]));

if (flag("--list")) {
  for (const item of EVALS) {
    const failure = failures.get(item.failure);
    console.log(`${item.id}  [${item.kind}]\n    ${item.title}\n    from: ${failure?.title ?? item.failure} (${failure?.frequency ?? "?"})`);
  }
  process.exit(0);
}

const ref = values("--ref")[0] ?? null;
const only = values("--only");
const base = values("--base")[0] ?? "main";
const selected = only.length ? EVALS.filter((item) => only.includes(item.id)) : EVALS;
if (only.length && selected.length !== only.length) {
  console.error(`Unknown eval id. Known: ${EVALS.map((item) => item.id).join(", ")}`);
  process.exit(2);
}

const subject = materializeSubject({ root, ref });
if (!subject.hasDependencies()) {
  subject.cleanup();
  console.error("Dependencies are not installed here, and several evals run the repo's own tests.\nRun: npm ci --prefer-offline --no-audit --no-fund");
  process.exit(2);
}

function attempt(item, context) {
  const started = Date.now();
  let outcome;
  try {
    outcome = item.run(subject, context);
  } catch (error) {
    outcome = { pass: false, detail: `eval crashed: ${error.message}` };
  } finally {
    subject.restore();
    subject.linkDependencies();
  }
  return { id: item.id, kind: item.kind ?? "constraint", title: item.title, failure: item.failure ?? null, ...outcome, ms: Date.now() - started };
}

let results;
let constraints;
try {
  results = selected.map((item) => attempt(item, { base }));
  constraints = only.length ? [] : CONSTRAINTS.filter((item) => !item.toolingOnly || (flag("--tooling-only") && !ref)).map((item) => attempt(item, { base }));
} finally {
  subject.cleanup();
}

const score = (kind) => {
  const of = results.filter((result) => !kind || result.kind === kind);
  return { passed: of.filter((result) => result.pass).length, total: of.length };
};
const summary = { guard: score("guard"), tooling: score("tooling"), guidance: score("guidance"), all: score() };

const label = ref ? `commit ${ref}` : "working tree";
console.log(`\nShowTracker agent evals - ${label}\n`);
for (const kind of ["guard", "tooling", "guidance"]) {
  const group = results.filter((result) => result.kind === kind);
  if (!group.length) continue;
  console.log(`${kind} ${summary[kind].passed}/${summary[kind].total}`);
  for (const result of group) console.log(`  ${result.pass ? "PASS" : "FAIL"}  ${result.id}\n        ${result.detail}`);
}
if (constraints.length) {
  console.log("constraints (not scored)");
  for (const result of constraints) console.log(`  ${result.pass ? "HOLD" : "BROKEN"}  ${result.id}\n        ${result.detail}`);
}
const percent = summary.all.total ? Math.round((100 * summary.all.passed) / summary.all.total) : 0;
console.log(`\nScore: ${summary.all.passed}/${summary.all.total} (${percent}%)  guard ${summary.guard.passed}/${summary.guard.total}, tooling ${summary.tooling.passed}/${summary.tooling.total}, guidance ${summary.guidance.passed}/${summary.guidance.total}`);

for (const path of values("--json")) {
  const strip = ({ ms, ...rest }) => rest; // timings differ per run; keep the file diffable
  writeFileSync(path, `${JSON.stringify({ subject: label, summary, results: results.map(strip), constraints: constraints.map(strip) }, null, 2)}\n`);
}

const brokenConstraints = constraints.filter((result) => !result.pass).length;
process.exit(summary.all.passed === summary.all.total && brokenConstraints === 0 ? 0 : 1);
