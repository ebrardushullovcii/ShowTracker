import { test, expect } from "@playwright/test";
import { buildSync } from "esbuild";

// Exercise the real effect lifecycle in React. Only navigation, AppState and
// the Convex transport are simulated, so the test never needs an account.
const bundle = buildSync({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      export { act, createElement } from "react";
      export { createRoot } from "react-dom/client";
      export { useProfileStats } from "./hooks/use-profile-stats";
    `,
  },
  external: ["@react-navigation/native", "react-native", "convex/react", "@/convex/_generated/api"],
  bundle: true,
  globalName: "profile",
  write: false,
}).outputFiles[0].text;

test.use({ channel: process.env.PW_CHANNEL });

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date("2026-01-10T00:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-10T00:01:00Z"));
  await page.evaluate(() => {
    window.IS_REACT_ACT_ENVIRONMENT = true;
    const listeners = new Set();
    const app = {
      currentState: "active",
      addEventListener: (_, fn) => {
        listeners.add(fn);
        return { remove: () => listeners.delete(fn) };
      },
    };
    const state = window.fixture = {
      focused: true, stats: { username: "Cached" }, library: [], requests: 0, identities: 0,
      setActive(active) {
        app.currentState = active ? "active" : "background";
        listeners.forEach(fn => fn(app.currentState));
      },
    };
    const request = async () => {
      state.requests++;
      if (state.failNext) {
        state.failNext = false;
        await new Promise((_, reject) => { state.fail = reject; });
      }
    };
    const stats = { getUserStats: "stats", getProfileIdentity: "identity", requestUserStatsRebuild: "request" };
    window.require = name => ({
      "@react-navigation/native": { useIsFocused: () => state.focused },
      "react-native": { AppState: app },
      "@/convex/_generated/api": { api: { stats } },
      "convex/react": {
        useMutation: key => key === "request" && request,
        useQuery(key, args) {
          if (args === "skip") return;
          if (key === "stats") return state.stats;
          if (key !== "identity") throw Error("Unexpected query");
          state.identities++;
          return { username: "Fallback" };
        },
      },
    })[name];
  });
  await page.addScriptTag({ content: bundle });
  await page.evaluate(() => {
    const root = profile.createRoot(document.createElement("div"));
    function Screen() {
      fixture.name = profile.useProfileStats(fixture.library).profileIdentity?.username;
      return null;
    }
    window.render = async changes => {
      Object.assign(fixture, changes);
      await profile.act(() => root.render(profile.createElement(Screen)));
    };
  });
});

const render = (page, changes) => page.evaluate(changes => window.render(changes), changes);
const count = page => page.evaluate(() => fixture.requests);
const stale = { statsStale: true, statsRebuiltAt: 1, username: "Cached" };

test("use cached identity until a missing row needs the lightweight fallback", async ({ page }) => {
  await render(page, {});
  expect(await page.evaluate(() => [fixture.name, fixture.identities])).toEqual(["Cached", 0]);
  await render(page, { stats: null });
  await page.clock.runFor(1);
  expect(await page.evaluate(() => [fixture.name, fixture.identities])).toEqual(["Fallback", 1]);
  expect(await count(page)).toBe(1);
});

test("only rebuild a stale version once, after a visible quiet second", async ({ page }) => {
  await render(page, { stats: stale, focused: false });
  await page.clock.runFor(2000);
  await render(page, { focused: true });
  await page.clock.runFor(500);
  await page.evaluate(() => fixture.setActive(false));
  await page.clock.runFor(2000);
  await page.evaluate(() => fixture.setActive(true));
  for (let i = 0; i < 10; i++) {
    await page.clock.runFor(170);
    await render(page, { library: [i] });
  }
  await page.clock.runFor(999);
  expect(await count(page)).toBe(0);
  await page.clock.runFor(1);
  expect(await count(page)).toBe(1);
  await render(page, { focused: false });
  await render(page, { focused: true, library: [11] });
  await page.clock.runFor(2000);
  expect(await count(page)).toBe(1);
});

test("a library change during a failing request preserves one retry, gated by visibility", async ({ page }) => {
  await render(page, { stats: stale, failNext: true });
  await page.clock.runFor(1000);
  expect(await count(page)).toBe(1);
  await render(page, { library: [1] });
  await page.evaluate(() => fixture.setActive(false));
  await page.evaluate(async () => {
    await profile.act(async () => fixture.fail(Error("Transient failure")));
  });
  await page.clock.runFor(4000);
  expect(await count(page)).toBe(1);
  await page.evaluate(() => fixture.setActive(true));
  await page.clock.runFor(2999);
  expect(await count(page)).toBe(1);
  await page.clock.runFor(1);
  expect(await count(page)).toBe(2);
  await page.clock.runFor(5000);
  expect(await count(page)).toBe(2);
});

test("first visit retries if the library arrives before the scheduling error", async ({ page }) => {
  await render(page, { stats: null, library: undefined, failNext: true });
  await page.clock.runFor(180);
  await render(page, { library: [1] });
  await page.evaluate(async () => {
    await profile.act(async () => fixture.fail(Error("Transient failure")));
  });
  await page.clock.runFor(3000);
  expect(await count(page)).toBe(2);
  await render(page, { stats: { username: "Cached" } });
  expect(await page.evaluate(() => fixture.name)).toBe("Cached");
});
