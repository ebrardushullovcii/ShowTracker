export type DeviceStatus = "allowed" | "blocked" | "error";

const RESYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;

export type PushSyncQueue = {
  run: (task: () => Promise<void>) => Promise<void>;
};

export function createPushSyncQueue(): PushSyncQueue {
  let tail: Promise<void> = Promise.resolve();
  return {
    run(task) {
      const next = tail.then(task, task);
      tail = next.then(() => undefined, () => undefined);
      return next;
    },
  };
}

// All WatchlistPushProvider effect instances share one Keychain key, so serialize
// token reconciliation across instances even when a disposed instance is still cleaning up.
const sharedPushSyncQueue = createPushSyncQueue();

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
  queue?: PushSyncQueue;
};

/**
 * Parses one plain token (legacy Keychain format) or newline-separated pending tokens
 * kept while a rotation or cleanup is still reconciling with the server.
 */
function parseStoredTokens(raw: string | null): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const part of raw.split("\n")) {
    const trimmed = part.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      tokens.push(trimmed);
    }
  }
  return tokens;
}

function formatStoredTokens(tokens: readonly string[]): string {
  return tokens.join("\n");
}

function sameTokenList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((token, index) => token === b[index]);
}

// One instance per enabled effect. Nothing about a successful registration
// should carry over to a new account or a newly enabled preference.
export function createWatchlistPushSync(deps: PushSyncDependencies) {
  const queue = deps.queue ?? sharedPushSyncQueue;
  let lastSynced: { timeZone: string; at: number } | null = null;
  let disposed = false;
  let syncing = false;
  let pendingSync = false;

  async function runOnce() {
    let blocked = false;
    try {
      const allowed = await deps.permissionAllowed();
      if (disposed) return;
      if (!allowed) {
        blocked = true;
        lastSynced = null;
        deps.setStatus("blocked");
        const stored = parseStoredTokens(await deps.readToken());
        if (disposed || stored.length === 0) return;

        const remaining: string[] = [];
        let firstError: unknown = null;
        for (const oldToken of stored) {
          try {
            await deps.unregisterDevice({ token: oldToken });
          } catch (error) {
            if (firstError === null) firstError = error;
            remaining.push(oldToken);
          }
        }
        if (remaining.length === 0) {
          await deps.deleteToken();
          return;
        }
        if (remaining.length < stored.length) {
          await deps.writeToken(formatStoredTokens(remaining));
        }
        throw firstError;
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

      const stored = parseStoredTokens(await deps.readToken());
      if (disposed) return;
      const token = await deps.requestToken();
      if (disposed) return;

      // Persist the active token alongside any prior unretired tokens BEFORE registering so
      // disposal, Keychain failures, or failed rotation cleanup can never orphan a server token.
      const tracked = [token, ...stored.filter((oldToken) => oldToken !== token)];
      if (!sameTokenList(tracked, stored)) {
        await deps.writeToken(formatStoredTokens(tracked));
      }
      if (disposed) return;

      await deps.registerDevice({ token, timeZone });

      const unretired = tracked.slice(1);
      if (unretired.length > 0) {
        const stillOld: string[] = [];
        let firstError: unknown = null;
        for (const oldToken of unretired) {
          try {
            await deps.unregisterDevice({ token: oldToken });
          } catch (error) {
            if (firstError === null) firstError = error;
            stillOld.push(oldToken);
          }
        }
        const nextStored = [token, ...stillOld];
        if (!sameTokenList(nextStored, tracked)) {
          await deps.writeToken(formatStoredTokens(nextStored));
        }
        if (firstError !== null) throw firstError;
      }

      if (disposed) return;
      lastSynced = { timeZone, at: deps.now() };
      deps.setStatus("allowed");
    } catch {
      lastSynced = null;
      // Keep the Settings link visible while blocked. A failed cleanup leaves
      // the remaining tokens available for another attempt on the next foreground.
      if (!disposed && !blocked) deps.setStatus("error");
    }
  }

  async function synchronize() {
    if (disposed) return;
    if (syncing) {
      pendingSync = true;
      return;
    }
    syncing = true;
    try {
      do {
        pendingSync = false;
        await queue.run(async () => {
          if (disposed) return;
          await runOnce();
        });
      } while (pendingSync && !disposed);
    } finally {
      syncing = false;
    }
  }

  return {
    synchronize,
    dispose: () => {
      disposed = true;
      pendingSync = false;
    },
  };
}
