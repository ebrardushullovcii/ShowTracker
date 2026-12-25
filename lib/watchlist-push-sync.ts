export type DeviceStatus = "allowed" | "blocked" | "error";

const RESYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;

type PushSyncDependencies = {
  now: () => number;
  timeZone: () => string;
  isDevice: boolean;
  permissionAllowed: () => Promise<boolean>;
  readToken: () => Promise<string | null>;
  requestToken: () => Promise<string>;
  writeToken: (token: string) => Promise<void>;
  deleteToken: () => Promise<void>;
  registerDevice: (args: { token: string; timeZone: string }) => Promise<unknown>;
  unregisterDevice: (args: { token: string }) => Promise<unknown>;
  setStatus: (status: DeviceStatus) => void;
};

// One instance per enabled effect. Nothing about a successful registration
// should carry over to a new account or a newly enabled preference.
export function createWatchlistPushSync(deps: PushSyncDependencies) {
  let lastSynced: { timeZone: string; at: number } | null = null;
  let disposed = false;
  let syncing = false;

  async function synchronize() {
    if (disposed || syncing) return;
    syncing = true;
    let blocked = false;
    try {
      const allowed = await deps.permissionAllowed();
      if (disposed) return;
      if (!allowed) {
        blocked = true;
        lastSynced = null;
        deps.setStatus("blocked");
        const oldToken = await deps.readToken();
        if (disposed || !oldToken) return;
        await deps.unregisterDevice({ token: oldToken });
        if (!disposed) await deps.deleteToken();
        return;
      }
      if (!deps.isDevice) {
        deps.setStatus("allowed");
        return;
      }
      const timeZone = deps.timeZone();
      if (lastSynced?.timeZone === timeZone) {
        const elapsed = deps.now() - lastSynced.at;
        if (elapsed >= 0 && elapsed < RESYNC_INTERVAL_MS) {
          deps.setStatus("allowed");
          return;
        }
      }

      const oldToken = await deps.readToken();
      if (disposed) return;
      const token = await deps.requestToken();
      if (disposed) return;
      await deps.registerDevice({ token, timeZone });
      if (disposed) return;
      if (token !== oldToken) {
        if (oldToken) await deps.unregisterDevice({ token: oldToken });
        if (disposed) return;
        await deps.writeToken(token);
      }
      if (disposed) return;
      lastSynced = { timeZone, at: deps.now() };
      deps.setStatus("allowed");
    } catch {
      lastSynced = null;
      // Keep the Settings link visible while blocked. A failed cleanup leaves
      // the token available for another attempt on the next foreground.
      if (!disposed && !blocked) deps.setStatus("error");
    } finally {
      syncing = false;
    }
  }

  return { synchronize, dispose: () => { disposed = true; } };
}
