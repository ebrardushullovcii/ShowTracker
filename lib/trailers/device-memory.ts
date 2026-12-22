import { deviceStorage } from "../auth/token-storage";
import { RETURNING_STORAGE_KEY } from "./returning";
import { REFUSED_TRAILERS_STORAGE_KEY, SEEN_TRAILERS_STORAGE_KEY } from "./seen";
import { WEAK_FITS_STORAGE_KEY } from "./weak-fits";

/** What the Trailers tab remembers follows one viewer. The next account on this device starts clean. */
export async function clearTrailerMemory() {
  await Promise.all(
    [SEEN_TRAILERS_STORAGE_KEY, REFUSED_TRAILERS_STORAGE_KEY, RETURNING_STORAGE_KEY, WEAK_FITS_STORAGE_KEY].map((key) =>
      deviceStorage.removeItem(key)
    )
  );
}
