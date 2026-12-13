import assert from "node:assert/strict";
import test from "node:test";
import { verifyStoreUpdate } from "./api/ios-updates";
import { canInstallUpdate, parseIosUpdatePolicy, updateKind } from "./ios-update-policy";

const release = {
  trackId: 6831314463,
  bundleId: "com.ebrardushullovci.showtracker",
  version: "0.1.10",
  minimumOsVersion: "15.1",
};

test("an absent, malformed or inconsistent update policy leaves the app usable", () => {
  for (const input of [
    undefined, "not json", "null", "{}", '{"latest":"v1"}', '{"latest":"0.2.3-beta"}',
    '{"latest":2}', '{"latest":"1.2","minimum":"1.3"}', '{"latest":"1","minimum":null}',
  ]) assert.equal(parseIosUpdatePolicy(input), null);
  assert.deepEqual(parseIosUpdatePolicy('{"latest":"0.1.8","link":"other"}'), { latest: "0.1.8" });
});

test("only versions strictly below minimum need to update and current or newer builds stay quiet", () => {
  const policy = parseIosUpdatePolicy('{"latest":"0.1.10","minimum":"0.1.8"}')!;
  assert.equal(updateKind("0.1.7", policy), "required");
  assert.equal(updateKind("0.1.8", policy), "optional");
  assert.equal(updateKind("0.1.9", policy), "optional");
  assert.equal(updateKind("0.1.10", policy), null);
  assert.equal(updateKind("1.0", policy), null);
  assert.equal(updateKind("", policy), null);
  assert.equal(updateKind("0.1.7", { latest: "0.1.10" }), "optional");
  assert.equal(updateKind("1.0", { latest: "1.0.0" }), null);
});

test("the correct app must be available in a compatible version in Apple's response", () => {
  const available = (data: unknown) => canInstallUpdate(data, "0.1.10", "26.5.1");
  assert.ok(available({ results: [release] }));
  assert.ok(available({ results: [{ ...release, version: "0.2", minimumOsVersion: "26.5.1" }] }));
  for (const override of [
    { version: "0.1.9" }, { minimumOsVersion: "26.5.2" }, { trackId: 1 }, { bundleId: "other" },
    { version: "preview" }, { minimumOsVersion: undefined },
  ]) assert.equal(available({ results: [{ ...release, ...override }] }), false);
  for (const data of [null, {}, { results: [] }, { results: [release, release] }]) {
    assert.equal(available(data), false);
  }
});

test("StoreKit storefront is used for the lookup, and unknown or cancelled checks cannot prompt", async (t) => {
  const controller = new AbortController();
  const request = t.mock.method(globalThis, "fetch", async () => Response.json({ results: [release] }));
  const check = (code: string | null) => verifyStoreUpdate(code, "0.1.10", "27", controller.signal);
  assert.equal(await check("CHE"), true);
  assert.equal(request.mock.calls[0].arguments[0], "https://itunes.apple.com/lookup?id=6831314463&country=CH");
  assert.equal(await check("ZZZ"), false);
  assert.equal(await check(null), false);
  controller.abort();
  assert.equal(await check("USA"), false);
  assert.equal(request.mock.callCount(), 1);
});
