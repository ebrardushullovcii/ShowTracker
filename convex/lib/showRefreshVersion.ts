import type { Doc } from "../_generated/dataModel";

// A nightly delta can change counts without advancing lastUpdated when its
// reconciliation timestamp predates the last edit. Compare both, as well as
// the provider identity used to fetch the response.
export function showRefreshVersion(show: Doc<"shows">) {
  return JSON.stringify([
    show.lastUpdated, show.releasedEpisodes, show.totalEpisodes, show.totalSeasons,
    show.status, show.confirmedRelease?.verifiedAt, show.mediaType, show.tmdbId,
    show.tvdbId, show.tvmazeId, show.anilistId, show.malId, show.imdbId,
    ...(show.timedReleaseAt === undefined ? [] : [show.timedReleaseAt]),
    ...(show.timedReleaseCount === undefined ? [] : [show.timedReleaseCount]),
  ]);
}
