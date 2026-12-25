import assert from "node:assert/strict";
import test from "node:test";
import { createWatchlistPushSync, type DeviceStatus } from "./watchlist-push-sync";

const sixHours = 6 * 60 * 60 * 1000;

function fixture(stored: string | null = "A") {
  const state = {
    now: 100, zone: "Europe/Belgrade", allowed: true, stored, token: "A",
    fail: "", calls: [] as string[], statuses: [] as DeviceStatus[],
  };
  const call = (name: string) => {
    state.calls.push(name);
    if (name === state.fail) throw new Error(name);
  };
  const deps = {
    now: () => state.now,
    timeZone: () => state.zone,
    isDevice: true,
    permissionAllowed: async () => { call("permission"); return state.allowed; },
    readToken: async () => { call("read"); return state.stored; },
    requestToken: async () => { call("request"); return state.token; },
    writeToken: async (token: string) => { call("write " + token); state.stored = token; },
    deleteToken: async () => { call("delete"); state.stored = null; },
    registerDevice: async ({ token, timeZone }: { token: string; timeZone: string }) =>
      call(`register ${token} ${timeZone}`),
    unregisterDevice: async ({ token }: { token: string }) => call("unregister " + token),
    setStatus: (status: DeviceStatus) => state.statuses.push(status),
  };
  const sync = createWatchlistPushSync(deps);
  async function foreground() {
    state.calls.length = 0;
    await sync.synchronize();
    return [...state.calls];
  }
  return { state, foreground, deps, sync };
}

const register = ["permission", "read", "request", "register A Europe/Belgrade"];

test("checks permission every foreground, skips Keychain and network until exactly six hours", async () => {
  const { state, foreground } = fixture();
  assert.deepEqual(await foreground(), register);
  state.now += sixHours - 1;
  assert.deepEqual(await foreground(), ["permission"]);
  state.now++;
  assert.deepEqual(await foreground(), register);
  assert.deepEqual(await foreground(), ["permission"]);
  assert.deepEqual(state.statuses, Array(4).fill("allowed"));
});

test("zone changes bypass the throttle, as does a clock that moved backwards", async () => {
  const { state, foreground } = fixture();
  await foreground();
  state.zone = "Asia/Tokyo";
  assert.deepEqual(await foreground(), [...register.slice(0, 3), "register A Asia/Tokyo"]);
  assert.deepEqual(await foreground(), ["permission"]);
  state.now--;
  assert.equal((await foreground()).at(-1), "register A Asia/Tokyo");
});

test("blocked cleanup unregisters before deleting, then permission restoration immediately registers", async () => {
  const { state, foreground } = fixture();
  await foreground();
  state.allowed = false;
  assert.deepEqual(await foreground(), ["permission", "read", "unregister A", "delete"]);
  assert.equal(state.stored, null);
  assert.deepEqual(await foreground(), ["permission", "read"]);
  state.allowed = true;
  assert.deepEqual(await foreground(), [...register, "write A"]);
  assert.deepEqual(state.statuses, ["allowed", "blocked", "blocked", "allowed"]);
});

test("unregister failure preserves the only token for cleanup on the next foreground", async () => {
  const { state, foreground } = fixture();
  await foreground();
  state.allowed = false;
  state.fail = "unregister A";
  assert.deepEqual(await foreground(), ["permission", "read", "unregister A"]);
  assert.equal(state.stored, "A");
  assert.equal(state.statuses.at(-1), "blocked");
  state.fail = "";
  assert.deepEqual(await foreground(), ["permission", "read", "unregister A", "delete"]);
  assert.equal(state.stored, null);
});

test("rotating a token registers first, retires the old token, and only writes changes", async () => {
  const { state, foreground } = fixture("old");
  assert.deepEqual(await foreground(), [...register, "unregister old", "write A"]);
  state.now += sixHours;
  assert.deepEqual(await foreground(), register);
  assert.equal(state.stored, "A");
});

test("failed registration never advances the throttle, removes the old token or suppresses a retry", async () => {
  const { state, foreground } = fixture("old");
  state.fail = register[3];
  assert.deepEqual(await foreground(), register);
  assert.equal(state.stored, "old");
  state.fail = "";
  assert.deepEqual(await foreground(), [...register, "unregister old", "write A"]);
  assert.deepEqual(state.statuses, ["error", "allowed"]);
  state.zone = "Asia/Tokyo";
  state.fail = "register A Asia/Tokyo";
  await foreground();
  state.zone = "Europe/Belgrade";
  assert.deepEqual(await foreground(), register);
});

test("failed rotation cleanup or persistence retries without losing the old key", async () => {
  for (const failure of ["unregister old", "write A"]) {
    const { state, foreground } = fixture("old");
    state.fail = failure;
    await foreground();
    assert.equal(state.stored, "old");
    assert.equal(state.statuses.at(-1), "error");
    state.fail = "";
    assert.deepEqual(await foreground(), [...register, "unregister old", "write A"]);
  }
});

test("a restarted effect has no previous account or preference throttle", async () => {
  const { state, deps, sync } = fixture();
  await sync.synchronize();
  sync.dispose();
  state.calls.length = 0;
  await sync.synchronize();
  assert.deepEqual(state.calls, []);
  await createWatchlistPushSync(deps).synchronize();
  assert.deepEqual(state.calls, register);
});

test("overlapping foreground events coalesce and a disposed effect stops before registering", async () => {
  const { state, sync } = fixture();
  await Promise.all([sync.synchronize(), sync.synchronize()]);
  assert.deepEqual(state.calls, register);
  const other = fixture(null);
  const pending = other.sync.synchronize();
  other.sync.dispose();
  await pending;
  assert.deepEqual(other.state.calls, ["permission"]);
  assert.deepEqual(other.state.statuses, []);
});

test("simulators report permission without trying to obtain a physical push token", async () => {
  const { state, deps } = fixture(null);
  await createWatchlistPushSync({ ...deps, isDevice: false }).synchronize();
  assert.deepEqual(state.calls, ["permission"]);
  assert.deepEqual(state.statuses, ["allowed"]);
});
