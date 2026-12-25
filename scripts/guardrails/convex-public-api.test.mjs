import assert from "node:assert/strict";
import test from "node:test";
import { compareWithContract, updateContract, readContract, formatContract } from "./convex-public-api.mjs";

const feed = { kind: "query", args: { "limit?": "number", filter: "string" }, returns: [{ id: "string", title: "string" }] };
const contract = { endpoints: { "shows.feed": { ...feed, calledBy: ["app 0.1.7-0.1.10"] } } };
const code = entry => new Map(entry ? [["shows.feed", entry]] : []);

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
