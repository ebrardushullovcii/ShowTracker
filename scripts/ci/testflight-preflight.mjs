#!/usr/bin/env node
// Pre-flight for the TestFlight workflow. Everything here used to be discovered only after the
// ~15 minute macOS build, at upload. It runs with the signing secrets in scope, so it uses Node
// built-ins only: no dependency is installed or imported.
//
//   node scripts/ci/testflight-preflight.mjs                 full check (needs the workflow's env)
//   node scripts/ci/testflight-preflight.mjs --config-only   repository checks only, no secrets
import { createPrivateKey, sign } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const BUNDLE_ID = "com.ebrardushullovci.showtracker";
const ASC_API = "https://api.appstoreconnect.apple.com";

// States a version only reaches once Apple has approved it. Approval closes that version's
// TestFlight train (ITMS-90186) and rejects every version that is not higher (ITMS-90062).
const APPROVED_STATES = new Set([
  "ACCEPTED",
  "PENDING_APPLE_RELEASE",
  "PENDING_DEVELOPER_RELEASE",
  "PROCESSING_FOR_APP_STORE",
  "PROCESSING_FOR_DISTRIBUTION",
  "PREORDER_READY_FOR_SALE",
  "READY_FOR_SALE",
  "READY_FOR_DISTRIBUTION",
  "REPLACED_WITH_NEW_VERSION",
  "REMOVED_FROM_SALE",
  "DEVELOPER_REMOVED_FROM_SALE",
]);

export function parseVersion(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(value ?? ""));
  return match ? match.slice(1).map(Number) : null;
}

export function compareVersions(a, b) {
  const left = parseVersion(a), right = parseVersion(b);
  if (!left || !right) throw new Error(`Cannot compare versions "${a}" and "${b}"`);
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  return 0;
}

export function resolveBuildProfile(eas, name, seen = new Set()) {
  const profile = eas?.build?.[name];
  if (!profile || seen.has(name)) return null;
  seen.add(name);
  const base = profile.extends ? resolveBuildProfile(eas, profile.extends, seen) : {};
  return base && { ...base, ...profile, ios: { ...base.ios, ...profile.ios } };
}

// The same facts the workflow asserts on the signed archive, read from the repository instead.
export function configProblems({ app, eas, profile, channel }) {
  const expo = app?.expo ?? {};
  const problems = [];
  if (!parseVersion(expo.version)) problems.push(`app.json expo.version "${expo.version}" is not MAJOR.MINOR.PATCH.`);
  if (expo.ios?.bundleIdentifier !== BUNDLE_ID) {
    problems.push(`app.json expo.ios.bundleIdentifier must be ${BUNDLE_ID}.`);
  }
  const runtime = expo.runtimeVersion;
  if (runtime?.policy !== "appVersion" && runtime !== expo.version) {
    problems.push("app.json expo.runtimeVersion must follow the app version: the archive check requires runtime == version.");
  }
  const projectId = expo.extra?.eas?.projectId;
  if (!projectId || expo.updates?.url !== `https://u.expo.dev/${projectId}`) {
    problems.push("app.json expo.updates.url must be https://u.expo.dev/<expo.extra.eas.projectId>.");
  }
  const plugins = (expo.plugins ?? []).map(plugin => (Array.isArray(plugin) ? plugin[0] : plugin));
  for (const [plugin, why] of [
    ["./plugins/withIosScene", "the archive check requires ShowTrackerSceneDelegate"],
    ["@bacons/apple-targets", "the archive check requires the widget extension"],
  ]) {
    if (!plugins.includes(plugin)) problems.push(`app.json expo.plugins must include ${plugin}: ${why}.`);
  }
  const build = resolveBuildProfile(eas, profile);
  if (!build) {
    problems.push(`eas.json has no usable build profile "${profile}".`);
  } else {
    if (build.channel !== channel) problems.push(`eas.json profile "${profile}" must use the "${channel}" update channel, not "${build.channel}".`);
    if (build.distribution !== "store") problems.push(`eas.json profile "${profile}" must use store distribution.`);
    if (build.ios?.credentialsSource !== "remote") problems.push(`eas.json profile "${profile}" must use remote iOS credentials: the runner has no credentials.json.`);
    if (build.ios?.simulator) problems.push(`eas.json profile "${profile}" builds for the simulator.`);
  }
  if (!/^\d+$/.test(String(eas?.submit?.production?.ios?.ascAppId ?? ""))) {
    problems.push("eas.json submit.production.ios.ascAppId must be the numeric App Store Connect app ID.");
  }
  return problems;
}

export function highestApproved(versions) {
  let highest = null;
  for (const { versionString, appStoreState, appVersionState } of versions) {
    if (!parseVersion(versionString)) continue;
    if (!APPROVED_STATES.has(appStoreState) && !APPROVED_STATES.has(appVersionState)) continue;
    if (!highest || compareVersions(versionString, highest) > 0) highest = versionString;
  }
  return highest;
}

// Returns why Apple would reject an upload of `version`, or null when its train is open.
export function trainProblem(version, versions) {
  const approved = highestApproved(versions);
  if (!approved || compareVersions(version, approved) > 0) return null;
  const [major, minor, patch] = parseVersion(approved);
  return `app.json is at ${version}, but Apple has already approved ${approved}. Its TestFlight train is closed, ` +
    `so the upload would be rejected after the full build (ITMS-90186 / ITMS-90062). ` +
    `Set expo.version in app.json (and package.json) above ${approved}, for example ${major}.${minor}.${patch + 1}.`;
}

// Individual App Store Connect keys sign with `sub: "user"` and no issuer.
export function ascToken({ keyId, privateKey, now = Date.now() }) {
  const key = createPrivateKey(privateKey);
  const issuedAt = Math.floor(now / 1000);
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${encode({ alg: "ES256", kid: keyId, typ: "JWT" })}.` +
    encode({ sub: "user", aud: "appstoreconnect-v1", iat: issuedAt, exp: issuedAt + 120 });
  const signature = sign("sha256", Buffer.from(body), { key, dsaEncoding: "ieee-p1363" });
  return `${body}.${signature.toString("base64url")}`;
}

export async function fetchAppStoreVersions({ appId, token, fetchImpl = fetch }) {
  const versions = [];
  const signal = AbortSignal.timeout(15_000); // Bound the whole lookup, including pagination.
  let url = `${ASC_API}/v1/apps/${appId}/appStoreVersions?filter[platform]=IOS` +
    "&fields[appStoreVersions]=versionString,appStoreState,appVersionState&limit=200";
  for (let page = 0; url && page < 10; page++) {
    if (!url.startsWith(`${ASC_API}/`)) throw new Error("App Store Connect returned an unexpected next page.");
    const response = await fetchImpl(url, {
      headers: { authorization: `Bearer ${token}` },
      redirect: "error",
      signal,
    });
    if (!response.ok) throw new Error(`App Store Connect answered HTTP ${response.status}.`);
    const body = await response.json();
    if (!Array.isArray(body?.data)) throw new Error("App Store Connect returned no version list.");
    for (const item of body.data) versions.push(item.attributes ?? {});
    url = body.links?.next;
  }
  if (url) throw new Error("Incomplete App Store Connect version list.");
  return versions;
}

// Only a definite answer from Apple blocks the build. If the question cannot be asked (network,
// permissions, an unreadable key), the build goes ahead exactly as it did before this check existed.
export async function checkTrain({ version, appId, keyId, privateKey, fetchImpl = fetch, attempts = 2 }) {
  let reason;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const versions = await fetchAppStoreVersions({ appId, token: ascToken({ keyId, privateKey }), fetchImpl });
      const problem = trainProblem(version, versions);
      return problem
        ? { status: "closed", message: problem }
        : { status: "open", message: `App Store Connect accepts ${version}: highest approved version is ${highestApproved(versions) ?? "none"}.` };
    } catch (error) {
      // Never put a crypto error, response body or authorization header in the workflow log.
      reason = /^App Store Connect answered HTTP \d{3}\.$/.test(error?.message)
        ? error.message : "The Apple version lookup failed.";
    }
  }
  return { status: "unknown", message: `Could not check the TestFlight train: ${reason} The build continues without this check.` };
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

async function main(argv, env) {
  const configOnly = argv.includes("--config-only");
  const app = readJson("app.json"), eas = readJson("eas.json");
  const profiles = configOnly
    ? [["testflight", "testflight"], ["app-store", "production"]]
    : [[env.BUILD_PROFILE || "testflight", env.UPDATE_CHANNEL || "testflight"]];
  const problems = profiles.flatMap(([profile, channel]) => configProblems({ app, eas, profile, channel }));

  if (!configOnly) {
    if (env.EXPO_TOKEN_SET !== "true") problems.push("Set EXPO_TOKEN in the testflight environment.");
    if (!env.ASC_KEY_ID || !env.ASC_PRIVATE_KEY) problems.push("Configure both ASC_TESTFLIGHT_KEY_ID and ASC_TESTFLIGHT_PRIVATE_KEY.");
  }
  const version = app.expo?.version;
  let train = null;
  if (!configOnly && problems.length === 0) {
    train = await checkTrain({
      version,
      appId: eas.submit.production.ios.ascAppId,
      keyId: env.ASC_KEY_ID,
      privateKey: env.ASC_PRIVATE_KEY,
    });
    if (train.status === "closed") problems.push(train.message);
    else console.log(train.status === "unknown" ? `::warning title=TestFlight pre-flight::${train.message}` : train.message);
  }

  for (const problem of [...new Set(problems)]) console.log(`::error title=TestFlight pre-flight::${problem}`);
  const passed = problems.length === 0;
  if (env.GITHUB_STEP_SUMMARY) {
    const lines = passed
      ? [`Pre-flight passed for ShowTracker ${version}.${train ? ` ${train.message}` : ""}`]
      : ["Pre-flight stopped this run before the iOS build:", "", ...[...new Set(problems)].map(problem => `- ${problem}`)];
    appendFileSync(env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`);
  }
  if (passed) console.log(`Pre-flight passed for ShowTracker ${version}${configOnly ? " (repository checks only)" : ""}.`);
  return passed ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main(process.argv.slice(2), process.env);
}
