// Run against a test account with watch history. No library data is written.
// UI_BASE_URL selects the app to test. Load TEST_EMAIL and TEST_PASSWORD from .env.test.
import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";

const baseURL = process.env.UI_BASE_URL ?? "http://localhost:8081";
assert.ok(process.env.TEST_EMAIL && process.env.TEST_PASSWORD, "Missing test credentials");
const browser = await chromium.launch({ channel: process.env.UI_BROWSER_CHANNEL || undefined });
try {
  const page = await browser.newPage({ baseURL });
  // The hosting provider's preview-only review drawer can intercept app clicks.
  if (new URL(baseURL).hostname.startsWith("deploy-preview-")) {
    await page.addInitScript(() => {
      document.addEventListener("DOMContentLoaded", () => {
        const style = document.createElement("style");
        style.textContent = "[data-netlify-deploy-id] { display: none !important; }";
        document.head.append(style);
      });
    });
  }
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const role = (type, name) => page.getByRole(type, { name }).last();
  const text = (name) => page.getByText(name, { exact: true }).last();
  const visible = (locator) => expect(locator).toBeVisible({ timeout: 20000 });
  await page.goto("/person/tmdb:person:1253360");
  await page.locator("input[type=email]").fill(process.env.TEST_EMAIL);
  await page.locator("input[type=password]").fill(process.env.TEST_PASSWORD);
  await page.locator("input[type=password]").press("Enter");
  await visible(text("Pedro Pascal"));
  await visible(text("Filmography"));

  for (const width of [1360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/show/tmdb:tv:100088");
    const crew = role("tab", /^Crew, \d+ members?$/i);
    await crew.press("Space");
    await expect(crew).toHaveAttribute("aria-selected", "true");
    const cast = role("tab", /^Cast, \d+ members?$/i);
    await cast.click();
    const actor = role("link", /Pedro Pascal.*Open profile/);
    await visible(actor);
    assert.ok((await actor.boundingBox()).height >= 44);
    await actor.focus();
    await page.keyboard.press("Enter");
    const roles = role("button", /^Filter by role,/i);
    await roles.click();
    const voice = role("radio", /^Voice/i);
    await voice.focus();
    await page.keyboard.press("Space");
    await expect(roles).toHaveAccessibleName("Filter by role, Voice");
    await visible(text("Fink (voice)"));
    await role("link", /^The Wild Robot,/).click();
    await page.waitForURL(/\/show\/tmdb(:|%3A)movie(:|%3A)1184918/);
    await visible(role("tab", /^Overview/i));
    await page.goBack();
    await expect(roles).toHaveAccessibleName("Filter by role, Voice");
    await visible(text("Fink (voice)"));
    await page.goBack();
    await expect(cast).toHaveAttribute("aria-selected", "true");
    console.log(`Nested navigation and cast link passed at ${width}px`);
  }

  await page.goto("/search");
  await role("button", /^People$/i).click();
  const pattern = "**/search/person?**";
  const input = page.locator("input[placeholder*='Search']");
  const attempts = [];
  await page.route(pattern, (route) => {
    attempts.push(Date.now());
    return attempts.length === 1
      ? route.fulfill({ status: 429, headers: { "Retry-After": "1", "Access-Control-Expose-Headers": "Retry-After" }, json: {} })
      : route.fulfill({ json: { results: [], total_pages: 0 } });
  });
  await input.fill("Discard");
  await input.fill("zzzznonexistentperson38219");
  await expect(page.getByText("No matches here.", { exact: true })).toHaveCount(2, { timeout: 20000 });
  assert.equal(attempts.length, 2);
  assert.ok(attempts[1] - attempts[0] >= 950, "Retry-After was ignored");
  await page.unroute(pattern);
  console.log("Debounce, empty sources and 429 backoff passed");
  await page.route(pattern, (route) => route.fulfill({ status: 503, json: {} }));
  await page.locator("input[placeholder*='Search']").fill("Kana Hanazawa");
  await visible(text("Retry"));
  await visible(text("Kana Hanazawa"));
  await page.unroute(pattern);
  await text("Retry").click();
  await expect(page.getByText("Kana Hanazawa", { exact: true })).toHaveCount(2, { timeout: 10000 });
  await visible(role("link", /Kana Hanazawa, Film & TV, TMDB/));
  await visible(role("link", /Kana Hanazawa, Anime, AniList/));
  await role("link", /Kana Hanazawa, Anime, AniList/).click();
  await visible(text("Load more credits"));
  const counts = page.getByText(/^\d+ titles(?: · \d+ in library)?$/).last();
  const initial = Number.parseInt(await counts.innerText(), 10);
  await text("Load more credits").click();
  await expect
    .poll(async () => Number.parseInt(await counts.innerText(), 10), { timeout: 20000 })
    .toBeGreaterThan(initial);
  const next = Number.parseInt(await counts.innerText(), 10);
  await text("Load all credits").click();
  await expect.poll(async () => Number.parseInt(await counts.innerText(), 10), { timeout: 20000 }).toBeGreaterThan(next);
  await text("Pause loading").click();
  await visible(text("Load all credits"));
  await text("Load all credits").click();
  await page.locator('a[href*="/show/"]').first().click();
  await page.waitForURL(/\/show\//);
  await visible(role("tab", /^Overview/i));
  await page.goBack();
  await visible(text("Load all credits"));
  console.log("Partial search, source labels, retry, paging, pausing and stop on blur passed");

  await page.goto("/recommendations");
  const refresh = role("button", "Refresh recommendations");
  await expect(refresh).toBeEnabled({ timeout: 30000 });
  const history = () => page.evaluate(() => JSON.parse(sessionStorage.getItem("showtracker.forYou.recent.all") ?? "[]"));
  const firstBatch = (await history()).at(-1);
  assert.ok(firstBatch.length);
  await refresh.click();
  await visible(page.getByText(/Refreshed from|Some sources were unavailable/).last());
  const rotation = () => page.evaluate(() => localStorage.getItem("showtracker.forYou.rotation.all"));
  const first = await rotation();
  assert.ok(Number(first) > 0);
  const refreshed = (await history()).at(-1);
  const overlap = (a, b) => b.slice(0, 12).filter((key) => a.slice(0, 12).includes(key)).length;
  console.log("Overlap in the first 12 after refresh", overlap(firstBatch, refreshed));
  await page.reload();
  await expect(refresh).toBeEnabled({ timeout: 30000 });
  const restored = await history();
  assert.deepEqual(restored[1], refreshed);
  assert.equal(restored.length, 3);
  console.log("Overlap in the first 12 after reload", overlap(refreshed, restored[2]));
  await refresh.click();
  await expect.poll(rotation, { timeout: 20000 }).toBe(String(Number(first) + 1));
  console.log("For You rotation survived reload");

  await page.setViewportSize({ width: 1360, height: 844 });
  await page.goto("/profile/settings");
  await text("Sign out").click();
  await page.locator('[aria-label="Sign out"]').last().click();
  await page.waitForURL(new URL("/", baseURL).href);
  await page.goto("/person/tmdb:person:1253360");
  await page.waitForURL(/\/login\?person=/);
  assert.deepEqual(await history(), []);
  assert.deepEqual(errors, []);
  console.log("Profile is protected again after sign-out");
} finally {
  await browser.close();
}
