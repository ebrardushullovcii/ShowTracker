import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const read = path => readFileSync(path, "utf8");

test("Apple password suggestions use the signed ShowTracker identity at the production host", t => {
  const { expo } = JSON.parse(read("app.json"));
  const domain = "showtrackerapp.netlify.app";
  const path = ".well-known/apple-app-site-association";
  const identity = expo.ios.appleTeamId + "." + expo.ios.bundleIdentifier;
  assert.equal(identity, "Q482PG5S54.com.ebrardushullovci.showtracker");
  assert.deepEqual(expo.ios.associatedDomains, ["webcredentials:" + domain]);
  const dir = mkdtempSync(join(tmpdir(), "showtracker-association-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "index.html"), "<html><head></head></html>");
  execFileSync(process.execPath, ["scripts/patch-web-export.mjs"], { env: { ...process.env, WEB_EXPORT_DIR: dir } });
  assert.deepEqual(JSON.parse(read(join(dir, path))), { webcredentials: { apps: [identity] } });
  const header = read("netlify.toml").split("[[headers]]").find(h => h.includes('for = "/' + path + '"'));
  assert.match(header, /Content-Type = "application\/json"/);
});

test("email identifies an iOS password account on both screens while password types remain distinct", () => {
  const login = read("app/(auth)/login.tsx");
  const registration = read("app/(auth)/register.tsx");
  for (const screen of [login, registration]) {
    assert.match(screen, /keyboardType="email-address" autoComplete=\{Platform.OS === "ios" \? "username" : "email"\}/);
  }
  assert.equal(login.match(/autoComplete="current-password"/g)?.length, 1);
  assert.equal(registration.match(/autoComplete="new-password"/g)?.length, 2);
});
