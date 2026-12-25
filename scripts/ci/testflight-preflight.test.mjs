import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  ascToken, checkTrain, compareVersions, configProblems, highestApproved, resolveBuildProfile, trainProblem,
} from "./testflight-preflight.mjs";

const app = JSON.parse(readFileSync("app.json", "utf8"));
const eas = JSON.parse(readFileSync("eas.json", "utf8"));
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const pem = privateKey.export({ type: "pkcs8", format: "pem" });
// The shape App Store Connect returned for ShowTracker on 2026-12-25: every released version stays READY_FOR_SALE.
const released = ["0.1.10", "0.1.9", "0.1.7", "0.1.6", "0.1.4"].map(versionString => (
  { versionString, appStoreState: "READY_FOR_SALE", appVersionState: "READY_FOR_DISTRIBUTION" }));
const page = (versions, next) => ({
  ok: true, status: 200,
  json: async () => ({ data: versions.map(attributes => ({ type: "appStoreVersions", attributes })), links: { next } }),
});

test("the repository's release configuration matches what the workflow asserts on the archive", () => {
  assert.deepEqual(configProblems({ app, eas, profile: "testflight", channel: "testflight" }), []);
  assert.deepEqual(configProblems({ app, eas, profile: "app-store", channel: "production" }), []);
});

test("a profile inherits its channel and signing source through extends", () => {
  assert.equal(resolveBuildProfile(eas, "app-store").channel, "production");
  assert.equal(resolveBuildProfile(eas, "app-store").ios.credentialsSource, "remote");
  assert.equal(resolveBuildProfile(eas, "testflight").ios.autoIncrement, true);
  assert.equal(resolveBuildProfile({ build: { a: { extends: "b" }, b: { extends: "a" } } }, "a"), null);
});

test("each release fact that fails after the build is reported before it", () => {
  const broken = structuredClone(app);
  broken.expo.version = "0.2";
  broken.expo.ios.bundleIdentifier = "com.example.other";
  broken.expo.runtimeVersion = "1.0.0";
  broken.expo.updates.url = "https://u.expo.dev/another-project";
  broken.expo.plugins = broken.expo.plugins.filter(plugin => plugin !== "./plugins/withIosScene");
  const problems = configProblems({ app: broken, eas, profile: "testflight", channel: "production" });
  for (const expected of [/MAJOR\.MINOR\.PATCH/, /bundleIdentifier/, /runtimeVersion/, /updates\.url/, /withIosScene/, /"production" update channel/]) {
    assert.ok(problems.some(problem => expected.test(problem)), `missing ${expected}`);
  }
  assert.match(configProblems({ app, eas, profile: "production", channel: "production" }).join(" "), /remote iOS credentials/);
  assert.match(configProblems({ app, eas, profile: "nope", channel: "testflight" }).join(" "), /no usable build profile/);
});

test("versions compare by number, not by text", () => {
  assert.equal(compareVersions("0.1.10", "0.1.9"), 1);
  assert.equal(compareVersions("0.1.7", "0.1.7"), 0);
  assert.equal(compareVersions("0.9.9", "1.0.0"), -1);
  assert.throws(() => compareVersions("0.1", "0.1.0"));
});

test("an approved version closes its own train and every lower one", () => {
  assert.equal(highestApproved(released), "0.1.10");
  assert.match(trainProblem("0.1.10", released), /already approved 0\.1\.10.*for example 0\.1\.11/);
  assert.match(trainProblem("0.1.8", released), /ITMS-90186/);
  assert.equal(trainProblem("0.1.11", released), null);
});

test("a version still being prepared or reviewed keeps its train open", () => {
  const pending = ["PREPARE_FOR_SUBMISSION", "WAITING_FOR_REVIEW", "IN_REVIEW", "REJECTED", "DEVELOPER_REJECTED"]
    .map(state => ({ versionString: "0.1.11", appStoreState: state, appVersionState: state }));
  assert.equal(trainProblem("0.1.11", [...released, ...pending]), null);
  assert.equal(trainProblem("0.1.0", []), null);
  assert.match(trainProblem("0.1.11", [{ versionString: "0.1.11", appVersionState: "PENDING_DEVELOPER_RELEASE" }]), /closed/);
});

test("the token is a two-minute ES256 JWT for an individual key and never carries an issuer", () => {
  const now = Date.UTC(2026, 11, 25);
  const [header, payload, signature] = ascToken({ keyId: "KEY123", privateKey: pem, now }).split(".");
  const decode = part => JSON.parse(Buffer.from(part, "base64url").toString());
  assert.deepEqual(decode(header), { alg: "ES256", kid: "KEY123", typ: "JWT" });
  assert.deepEqual(decode(payload), { sub: "user", aud: "appstoreconnect-v1", iat: now / 1000, exp: now / 1000 + 120 });
  assert.ok(verify("sha256", Buffer.from(`${header}.${payload}`),
    { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url")));
});

test("a closed train stops the run, read across pages from Apple's host only", async () => {
  const requests = [];
  const next = "https://api.appstoreconnect.apple.com/v1/apps/1/appStoreVersions?cursor=2";
  const fetchImpl = async (url, options) => {
    assert.equal(options.redirect, "error");
    requests.push([url, options.headers.authorization]);
    return requests.length === 1 ? page(released.slice(1), next) : page(released.slice(0, 1));
  };
  const result = await checkTrain({ version: "0.1.10", appId: "1", keyId: "K", privateKey: pem, fetchImpl });
  assert.equal(result.status, "closed");
  assert.equal(requests.length, 2);
  assert.match(requests[0][0], /^https:\/\/api\.appstoreconnect\.apple\.com\/v1\/apps\/1\/appStoreVersions\?filter\[platform\]=IOS/);
  assert.match(requests[0][1], /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);

  const elsewhere = async () => page(released, "https://example.com/next");
  assert.equal((await checkTrain({ version: "0.1.11", appId: "1", keyId: "K", privateKey: pem, fetchImpl: elsewhere })).status, "unknown");
});

test("an open train passes and names the highest approved version", async () => {
  const result = await checkTrain({ version: "0.1.11", appId: "1", keyId: "K", privateKey: pem, fetchImpl: async () => page(released) });
  assert.deepEqual(result, { status: "open", message: "App Store Connect accepts 0.1.11: highest approved version is 0.1.10." });
});

test("when Apple cannot be asked, the build continues and no secret reaches the message", async () => {
  let calls = 0;
  const failures = [
    async () => { calls++; return { ok: false, status: 403, json: async () => ({}) }; },
    async (url, options) => { throw new Error("fetch failed " + options.headers.authorization); },
    async () => ({ ok: true, status: 200, json: async () => ({ errors: [] }) }),
  ];
  for (const fetchImpl of failures) {
    const result = await checkTrain({ version: "0.1.10", appId: "1", keyId: "K", privateKey: pem, fetchImpl });
    assert.equal(result.status, "unknown");
    assert.match(result.message, /build continues/);
    assert.doesNotMatch(result.message, /Bearer/);
  }
  assert.equal(calls, 2, "a failed request is retried once");
  const unreadable = await checkTrain({ version: "0.1.10", appId: "1", keyId: "K", privateKey: "not a key", fetchImpl: failures[0] });
  assert.equal(unreadable.status, "unknown");
  assert.doesNotMatch(unreadable.message, /not a key/);
});
