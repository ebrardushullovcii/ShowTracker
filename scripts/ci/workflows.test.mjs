import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { parse } from "yaml";

// Check the parsed workflows so quoted keys, inline maps and alternate trigger syntax count too.
const dir = ".github/workflows";
const workflows = Object.fromEntries(readdirSync(dir).filter(name => /\.ya?ml$/i.test(name))
  .map(name => [name, parse(readFileSync(join(dir, name), "utf8"))]));
const signing = workflows["testflight.yml"];
const ci = workflows["ci.yml"];
const retry = workflows["testflight-retry.yml"];

test("every action and reusable workflow is pinned to a full commit", () => {
  for (const [name, workflow] of Object.entries(workflows)) {
    for (const job of Object.values(workflow.jobs)) {
      for (const step of [job, ...(job.steps ?? [])]) {
        if ("uses" in step) assert.match(step.uses, /@[0-9a-f]{40}$/, name);
        if (step.uses?.startsWith("actions/checkout@")) assert.equal(step.with?.["persist-credentials"], false);
      }
    }
  }
});

test("only the two main-branch release jobs can use secrets or a deployment environment", () => {
  for (const [name, workflow] of Object.entries(workflows)) {
    assert.doesNotMatch(JSON.stringify(workflow.on), /pull_request_target/i, name);
    if (workflow === signing) continue;
    assert.doesNotMatch(JSON.stringify(workflow), /\bsecrets\b|"environment":/i, name);
  }
  assert.deepEqual(Object.keys(signing.on).sort(), ["push", "workflow_dispatch"]);
  assert.deepEqual(signing.on.push.branches, ["main"]);
  assert.deepEqual(signing.permissions, { contents: "read" });
  assert.deepEqual(Object.keys(signing.jobs).sort(), ["preflight", "testflight"]);
  for (const job of Object.values(signing.jobs)) {
    assert.equal(job.if, "github.ref == 'refs/heads/main' && contains(fromJSON('[\"99851772\", \"108461578\"]'), github.actor_id)");
    assert.equal(job.environment, "testflight");
    assert.equal(job.permissions, undefined);
  }
  assert.equal(signing.jobs.testflight.needs, "preflight");
});

test("Linux PR checks are read-only and include both TypeScript projects, all tests and evals", () => {
  assert.ok("pull_request" in ci.on);
  assert.deepEqual(ci.on.push.branches, ["main"]);
  assert.deepEqual(ci.permissions, { contents: "read" });
  assert.equal(ci.jobs.check["runs-on"], "ubuntu-latest");
  for (const job of Object.values(ci.jobs)) assert.equal(job.permissions, undefined);
  assert.deepEqual(ci.jobs.check.strategy.matrix.include.map(row => row.command).sort(),
    ["node scripts/ci/run-tests.mjs", "npm run agent:evals", "npm run lint", "npm run typecheck"]);
});

test("no cache can restore dependencies or build products into a signing job", () => {
  for (const job of Object.values(signing.jobs)) {
    for (const step of job.steps) {
      if (step.uses) assert.match(step.uses, /^actions\/(checkout|setup-node)@/);
      if (step.uses?.startsWith("actions/setup-node@")) assert.equal(step.with?.["package-manager-cache"], false);
    }
  }
  // Exclude only the explicit opt-out above. Catch cache actions, setup inputs and shell restores.
  const text = JSON.stringify(signing).replaceAll('"package-manager-cache":false', "");
  assert.doesNotMatch(text, /cache|restore-keys|DerivedData|CocoaPods|\/Pods\b/i);
});

test("only reviewed non-app locations may skip TestFlight, while app and Convex paths always build", () => {
  // An allowlist rules out broad globs as well as targeted exclusions anywhere in app/ or convex/.
  assert.deepEqual(signing.on.push["paths-ignore"], [
    ".github/**", "*.md", "docs/**", "scripts/**", "public/**", "netlify.toml", ".eslintrc.js", ".env.example", ".gitignore",
  ]);
  assert.equal(signing.on.push.paths, undefined);
});

test("a newer push replaces only another push, and signing is serialized", () => {
  assert.equal(signing.concurrency.group, "showtracker-testflight-${{ github.event_name == 'push' && 'push' || github.run_id }}");
  assert.equal(signing.concurrency["cancel-in-progress"], "${{ github.event_name == 'push' }}");
  assert.deepEqual(signing.jobs.testflight.concurrency, {
    group: "showtracker-ios-build", "cancel-in-progress": false, queue: "max",
  });
});

test("only a failed first release attempt on main can request a retry, without checking out code", () => {
  assert.deepEqual(retry.on, { workflow_run: { workflows: [signing.name], types: ["completed"] } });
  assert.deepEqual(retry.permissions, {});
  const job = retry.jobs.retry;
  assert.deepEqual(job.permissions, { actions: "write", contents: "read" });
  assert.match(job.if, /workflow_run\.run_attempt == 1\b/);
  assert.match(job.if, /workflow_run\.head_branch == 'main'/);
  assert.match(job.if, /workflow_run\.conclusion == 'failure'/);
  assert.equal(job.steps.length, 1);
  assert.equal(job.steps[0].uses, undefined);
  assert.match(job.steps[0].run, /\.labels == \["xcode-27"\]/);
  assert.match(job.steps[0].run, /commits\/main/);
});
