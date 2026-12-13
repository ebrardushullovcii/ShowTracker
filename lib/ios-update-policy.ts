export type IosUpdatePolicy = { latest: string; minimum?: string };
export type UpdateKind = "required" | "optional";

function version(value: unknown): value is string {
  return typeof value === "string" && /^\d{1,6}(?:\.\d{1,6}){0,2}$/.test(value);
}

function compare(left: string, right: string) {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

export function parseIosUpdatePolicy(raw?: string): IosUpdatePolicy | null {
  if (!raw) return null;
  try {
    const { latest, minimum } = JSON.parse(raw);
    if (!version(latest)) return null;
    if (minimum === undefined) return { latest };
    if (!version(minimum) || compare(minimum, latest) > 0) return null;
    return { latest, minimum };
  } catch {
    return null;
  }
}

export function updateKind(installed: string, policy: IosUpdatePolicy): UpdateKind | null {
  if (!version(installed) || compare(installed, policy.latest) >= 0) return null;
  return policy.minimum && compare(installed, policy.minimum) < 0 ? "required" : "optional";
}

export const APP_STORE_ID = 6831314463;

export function canInstallUpdate(response: unknown, latest: string, ios: string): boolean {
  const results = (response as { results?: unknown } | null)?.results;
  if (!Array.isArray(results) || results.length !== 1 || !version(ios)) return false;
  const app = results[0];
  return app?.trackId === APP_STORE_ID && app.bundleId === "com.ebrardushullovci.showtracker"
    && version(app.version) && compare(app.version, latest) >= 0
    && version(app.minimumOsVersion) && compare(app.minimumOsVersion, ios) <= 0;
}
