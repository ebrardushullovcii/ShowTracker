import assert from "node:assert/strict";
import test from "node:test";
import { createWatchlistPushSync, type DeviceStatus } from "./watchlist-push-sync";

const sixHours = 6 * 60 * 60 * 1000;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function fixture(stored: string | null = "A") {
  const state = {
    now: 100, zone: "Europe/Belgrade", allowed: true, stored, token: "A",
    fail: "", calls: [] as string[], statuses: [] as DeviceStatus[],
    hold: new Map<string, Promise<void>>(),
    onCall: null as ((name: string) => void) | null,
  };
  const call = async (name: string) => {
    state.calls.push(name);
    state.onCall?.(name);
    const gate = state.hold.get(name);
    if (gate) {
      state.hold.delete(name);
      await gate;
    }
    if (name === state.fail) throw new Error(name);
  };
  const deps = {
    now: () => state.now,
    timeZone: () => state.zone,
    isDevice: true,
    permissionAllowed: async () => { await call("permission"); return state.allowed; },
    readToken: async () => { await call("read"); return state.stored; },
    requestToken: async () => { await call("request"); return state.token; },
    writeToken: async (token: string) => { await call("write " + token); state.stored = token; },
    deleteToken: async () => { await call("delete"); state.stored = null; },
    registerDevice: async ({ token, timeZone }: { token: string; timeZone: string }) =>
      await call(`register ${token} ${timeZone}`),
    unregisterDevice: async ({ token }: { token: string }) => await call("unregister " + token),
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
  assert.deepEqual(await foreground(), ["permission", "read", "request", "write A", "register A Europe/Belgrade"]);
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

test("rotating a token persists both tokens before registering, retires the old one, and collapses Keychain", async () => {
  const { state, foreground } = fixture("old");
  assert.deepEqual(await foreground(), [
    "permission",
    "read",
    "request",
    "write A\nold",
    "register A Europe/Belgrade",
    "unregister old",
    "write A",
  ]);
  state.now += sixHours;
  assert.deepEqual(await foreground(), register);
  assert.equal(state.stored, "A");
});

test("Keychain write failure aborts before registering an untracked server token", async () => {
  const { state, foreground } = fixture(null);
  state.fail = "write A";
  assert.deepEqual(await foreground(), ["permission", "read", "request", "write A"]);
  assert.equal(state.stored, null);
  assert.equal(state.statuses.at(-1), "error");
});

test("failed rotation cleanup followed immediately by blocked permission unregisters BOTH tokens", async () => {
  const { state, foreground } = fixture("old");
  state.fail = "unregister old";
  await foreground();
  assert.equal(state.stored, "A\nold");
  assert.equal(state.statuses.at(-1), "error");

  state.fail = "";
  state.allowed = false;
  assert.deepEqual(await foreground(), ["permission", "read", "unregister A", "unregister old", "delete"]);
  assert.equal(state.stored, null);
  assert.equal(state.statuses.at(-1), "blocked");
});

test("failed registration never advances the throttle, drops old token tracking, or suppresses a retry", async () => {
  const { state, foreground } = fixture("old");
  state.fail = "register A Europe/Belgrade";
  assert.deepEqual(await foreground(), [
    "permission",
    "read",
    "request",
    "write A\nold",
    "register A Europe/Belgrade",
  ]);
  assert.equal(state.stored, "A\nold");
  state.fail = "";
  assert.deepEqual(await foreground(), [
    "permission",
    "read",
    "request",
    "register A Europe/Belgrade",
    "unregister old",
    "write A",
  ]);
  assert.deepEqual(state.statuses, ["error", "allowed"]);
  state.zone = "Asia/Tokyo";
  state.fail = "register A Asia/Tokyo";
  await foreground();
  state.zone = "Europe/Belgrade";
  assert.deepEqual(await foreground(), register);
});

test("disposal during registration still leaves the registered token persisted for future blocked cleanup", async () => {
  const { state, deps, sync } = fixture(null);
  const gate = deferred();
  state.hold.set("register A Europe/Belgrade", gate.promise);
  state.onCall = (name) => {
    if (name === "register A Europe/Belgrade") sync.dispose();
  };
  const pending = sync.synchronize();
  gate.resolve();
  await pending;

  assert.equal(state.stored, "A");
  assert.deepEqual(state.statuses, []);

  // Later effect with blocked permissions cleans up the registered token A cleanly.
  state.allowed = false;
  state.calls.length = 0;
  await createWatchlistPushSync(deps).synchronize();
  assert.deepEqual(state.calls, ["permission", "read", "unregister A", "delete"]);
  assert.equal(state.stored, null);
});

test("overlapping foreground during blocked unregister coalesces into a trailing sync when permission is restored", async () => {
  const { state, sync } = fixture("A");
  const gate = deferred();
  state.allowed = false;
  state.hold.set("unregister A", gate.promise);

  const inFlight = sync.synchronize();
  // Wait until unregisterDevice is suspended.
  while (!state.calls.includes("unregister A")) {
    await Promise.resolve();
  }

  // User re-enables notifications in Settings and returns to foreground mid-unregister.
  state.allowed = true;
  await sync.synchronize();

  // Release blocked cleanup; trailing sync runs automatically without needing a third foreground.
  gate.resolve();
  await inFlight;

  assert.equal(state.stored, "A");
  assert.equal(state.statuses.at(-1), "allowed");
  assert.deepEqual(state.calls.slice(-5), [
    "permission",
    "read",
    "request",
    "write A",
    "register A Europe/Belgrade",
  ]);
});

test("overlapping foreground during allowed registration coalesces into a trailing blocked cleanup", async () => {
  const { state, sync } = fixture(null);
  const gate = deferred();
  state.hold.set("register A Europe/Belgrade", gate.promise);

  const inFlight = sync.synchronize();
  while (!state.calls.includes("register A Europe/Belgrade")) {
    await Promise.resolve();
  }

  state.allowed = false;
  await sync.synchronize();
  gate.resolve();
  await inFlight;

  assert.equal(state.stored, null);
  assert.equal(state.statuses.at(-1), "blocked");
  assert.deepEqual(state.calls.slice(-4), ["permission", "read", "unregister A", "delete"]);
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

test("overlapping allowed foregrounds coalesce without re-registering, and disposed effects stop before registering", async () => {
  const { state, sync } = fixture();
  await Promise.all([sync.synchronize(), sync.synchronize()]);
  assert.deepEqual(state.calls, [...register, "permission"]);

  // Disposed synchronously before queued turn starts: skips even permission check.
  const immediate = fixture(null);
  const immediatePending = immediate.sync.synchronize();
  immediate.sync.dispose();
  await immediatePending;
  assert.deepEqual(immediate.state.calls, []);
  assert.deepEqual(immediate.state.statuses, []);

  // Disposed while permission check is in flight: stops before reading or registering.
  const midFlight = fixture(null);
  const permGate = deferred();
  midFlight.state.hold.set("permission", permGate.promise);
  const midPending = midFlight.sync.synchronize();
  while (!midFlight.state.calls.includes("permission")) {
    await Promise.resolve();
  }
  midFlight.sync.dispose();
  permGate.resolve();
  await midPending;
  assert.deepEqual(midFlight.state.calls, ["permission"]);
  assert.deepEqual(midFlight.state.statuses, []);
});

test("simulators report permission without trying to obtain a physical push token", async () => {
  const { state, deps } = fixture(null);
  await createWatchlistPushSync({ ...deps, isDevice: false }).synchronize();
  assert.deepEqual(state.calls, ["permission"]);
  assert.deepEqual(state.statuses, ["allowed"]);
});

test("disposed blocked cleanup serializes ahead of a replacement instance sharing Keychain", async () => {
  const { state, deps, sync: oldInstance } = fixture("T");
  state.token = "T";
  state.allowed = false;
  const gate = deferred();
  state.hold.set("unregister T", gate.promise);

  // Old blocked instance starts unregistering T, then gets disposed (e.g., toggle off/on or account switch).
  const oldRun = oldInstance.synchronize();
  while (!state.calls.includes("unregister T")) {
    await Promise.resolve();
  }
  oldInstance.dispose();

  // Replacement instance starts with notifications allowed while old cleanup is still in flight.
  state.allowed = true;
  const replacement = createWatchlistPushSync(deps);
  const newRun = replacement.synchronize();

  // Release the old cleanup: it finishes unregister + delete BEFORE the replacement reads Keychain.
  gate.resolve();
  await Promise.all([oldRun, newRun]);

  assert.equal(state.stored, "T");
  assert.equal(state.statuses.at(-1), "allowed");
  assert.deepEqual(state.calls, [
    "permission",
    "read",
    "unregister T",
    "delete",
    "permission",
    "read",
    "request",
    "write T",
    "register T Europe/Belgrade",
  ]);

  // A subsequent blocked sync still finds T in Keychain and unregisters it cleanly.
  state.allowed = false;
  state.calls.length = 0;
  await replacement.synchronize();
  assert.deepEqual(state.calls, ["permission", "read", "unregister T", "delete"]);
  assert.equal(state.stored, null);
});
