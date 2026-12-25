import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { CONTRACT_FILE, compareWithContract, updateContract, readContract, readPreviousContract, formatContract } from "./convex-public-api.mjs";

const feed = { kind: "query", args: { "limit?": "number", filter: "string" }, returns: [{ id: "string", title: "string" }] };
const contract = { endpoints: { "shows.feed": { ...feed, calledBy: ["app 0.1.7-0.1.10"] } } };
const code = entry => new Map(entry ? [["shows.feed", entry]] : []);

test("caller history follows the branch point even when main gains new callers", t => {
  const root = mkdtempSync(join(tmpdir(), "caller-history-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  const commit = snapshot => {
    writeFileSync(join(root, CONTRACT_FILE), JSON.stringify(snapshot));
    git("add", CONTRACT_FILE);
    git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "snapshot");
  };
  git("init", "-q", "-b", "main");
  mkdirSync(join(root, dirname(CONTRACT_FILE)), { recursive: true });
  commit(contract);
  assert.deepEqual(readPreviousContract(root), contract); // local main only
  git("branch", "feature");
  commit({ endpoints: { ...contract.endpoints, "shows.new": feed } });
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("checkout", "-q", "feature");
  commit({ endpoints: {} });
  assert.deepEqual(readPreviousContract(root), contract);
});

test("removed and renamed endpoints identify the affected builds", () => {
  const { breaking } = compareWithContract(contract, code());
  assert.match(breaking[0], /shows.feed: was removed or renamed.*app 0\.1\.7-0\.1\.10/);
});

for (const [problem, change] of [
  ["kind", { kind: "mutation" }],
  ["dropped optional argument", { args: { filter: "string" } }],
  ["optional to required", { args: { limit: "number", filter: "string" } }],
  ["new required argument", { args: { ...feed.args, region: "string" } }],
  ["argument type", { args: { ...feed.args, filter: "number" } }],
  ["missing result field", { returns: [{ id: "string" }] }],
  ["renamed result field", { returns: [{ id: "string", name: "string" }] }],
  ["nullable result field", { returns: [{ id: "string", title: { $union: ["null", "string"] } }] }],
  ["result no longer an array", { returns: feed.returns[0] }],
]) {
  test("contract and updater refuse incompatible " + problem, () => {
    const changed = code({ ...feed, ...change });
    assert.equal(compareWithContract(contract, changed).breaking.length, 1);
    assert.throws(() => updateContract(".", contract, changed), /shows.feed/);
  });
}

test("new optional arguments and additive result fields can be recorded", () => {
  const changed = code({ ...feed, args: { ...feed.args, "region?": "string" }, returns: [{ ...feed.returns[0], count: "number" }] });
  assert.deepEqual(compareWithContract(contract, changed), { breaking: [], stale: ["shows.feed"] });
  const relaxed = code({ ...feed, args: { "limit?": "number", "filter?": { $union: ["string", "undefined"] } } });
  assert.deepEqual(compareWithContract(contract, relaxed), { breaking: [], stale: ["shows.feed"] });
});

test("contract preserves callers no longer in the source tree and follows shared optional validators", () => {
  const snapshot = readContract(process.cwd());
  const endpoints = snapshot.endpoints;
  assert.ok(endpoints["stats.getUserProfileSummary"].calledBy.includes("app 0.1.0-0.1.6"));
  assert.ok(endpoints["watchlistWidget.mark"].calledBy.some(path => path.endsWith(".swift")));
  assert.ok(endpoints["scheduleConfidence.applyConfirmedReleasePage"].calledBy.includes("scripts/release-timing.mjs"));
  assert.ok(endpoints["shows.getHomeActiveFeed"].args["mediaFilter?"]);
  assert.deepEqual(JSON.parse(formatContract(snapshot)), snapshot);
});
