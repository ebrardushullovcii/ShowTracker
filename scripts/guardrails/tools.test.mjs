import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CONSTRAINTS } from "../agent-evals/evals.mjs";
import { materializeSubject } from "../agent-evals/subject.mjs";
import { schemaIndexes, hasIndex } from "../convex-schema-map.mjs";
import { checkCommandSafety } from "../cli-safety-guard.mjs";
import { homeWatchlistTests, listTestFiles } from "./repo-graph.mjs";

test("no-skill-packs checks the selected revision even outside the eval copy", t => {
  const root = mkdtempSync(join(tmpdir(), "skill-packs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  const constraint = CONSTRAINTS.find(item => item.id === "no-skill-packs");
  const check = ref => {
    const subject = materializeSubject({ root, ref, withDependencies: false });
    t.after(() => subject.cleanup());
    return constraint.run(subject);
  };

  git("init", "-q");
  writeFileSync(join(root, "AGENTS.md"), "Fixture");
  mkdirSync(join(root, ".agents/skills/demo"), { recursive: true });
  writeFileSync(join(root, ".agents/skills/demo/SKILL.md"), "Demo");
  git("add", "-f", "AGENTS.md", ".agents");
  git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "pack");
  rmSync(join(root, ".agents"), { recursive: true });
  assert.equal(check().pass, true);
  writeFileSync(join(root, "skills-lock.json"), "{}");
  assert.deepEqual(check(), { pass: false, detail: "present: skills-lock.json" });
  assert.deepEqual(check("HEAD"), { pass: false, detail: "present: .agents/skills" });
});

test("the local schema reports ordered fields and keeps adjacent auth indexes separate", () => {
  const map = schemaIndexes();
  assert.deepEqual(map.feedProjections.by_user_media_status_homeSortAt, ["userId", "mediaType", "status", "homeSortAt"]);
  assert.ok(hasIndex(map, "authVerifiers", "by_sessionId"));
  assert.ok(!hasIndex(map, "registrationSettings", "by_sessionId"));
  assert.ok(!hasIndex(map, "feedProjections", "by_user_homeSortAt"));
});

test("CLI preflight distinguishes mistakes from warnings and does not execute the command", () => {
  for (const command of ["eas credentials", "eas env:list --non-interactive", "expo start --offline --lan",
    "git push origin HEAD:main", "git push origin refs/heads/main"]) {
    assert.equal(checkCommandSafety(command).ok, false, command);
  }
  for (const command of ["npm run check", "git push origin fix-main", "git push origin main:feature"]) {
    assert.deepEqual(checkCommandSafety(command), { ok: true, issues: [] });
  }
  assert.equal(checkCommandSafety("tsc --noEmit").issues[0].severity, "warn");
});

test("new tracking, named and indirectly importing tests are discovered without editing a list", t => {
  const root = mkdtempSync(join(tmpdir(), "home-discovery-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (file, body = "") => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), body);
  };
  write("app/(tabs)/home/index.tsx", "import '@/lib/tracking/new-rule';");
  write("lib/tracking/new-rule.ts");
  write("support/helper.ts", "export * from '../lib/tracking/new-rule';");
  write("tests/nested/indirect.test.mjs", "import '../../support/helper';");
  write("tests/home.test.js");
  write("lib/tracking/stub.test.ts");
  write("tests/other.test.ts");
  assert.deepEqual(homeWatchlistTests(root), ["lib/tracking/stub.test.ts", "tests/home.test.js", "tests/nested/indirect.test.mjs"]);
  assert.equal(listTestFiles(root).length, 4);
});
