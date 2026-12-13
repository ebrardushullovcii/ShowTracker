import { whereAlpha3 } from "iso-3166-1";
import { APP_STORE_ID, canInstallUpdate } from "../ios-update-policy";

// The account's StoreKit storefront can differ from the phone's language and region.
export async function verifyStoreUpdate(countryCode: string | null, latest: string, ios: string, signal: AbortSignal) {
  if (!countryCode || signal.aborted) return false;
  const country = whereAlpha3(countryCode)?.alpha2;
  if (!country) return false;
  const url = `https://itunes.apple.com/lookup?id=${APP_STORE_ID}&country=${country}`;
  const response = await fetch(url, { signal, cache: "no-store" });
  return response.ok && canInstallUpdate(await response.json(), latest, ios);
}
