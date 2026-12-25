import { toHttpsImageUrl } from "../lib/image-url";

const TMDB_LARGE_STILL_PREFIX = "https://image.tmdb.org/t/p/w780/";
const TMDB_THUMB_STILL_PREFIX = "https://image.tmdb.org/t/p/w300/";

export function toEpisodeThumbUrl(url?: string): string {
  const httpsUrl = toHttpsImageUrl(url);
  if (httpsUrl.startsWith(TMDB_LARGE_STILL_PREFIX)) {
    return `${TMDB_THUMB_STILL_PREFIX}${httpsUrl.slice(TMDB_LARGE_STILL_PREFIX.length)}`;
  }
  return httpsUrl;
}
