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

const TIMED_RELEASE_EXACT_INDICES = [0, 1, 2, 5, 6, 7, 9, 13] as const;
const TIMED_RELEASE_FILL_ONLY_INDICES = [4, 8, 10, 11, 12] as const;

// A scheduled airtime publication remains valid when client tracking enriches
// non-authoritative metadata (raising totalSeasons or filling a previously
// missing status or secondary provider ID) without superseding the timed
// release, counts, lastUpdated, or primary provider identity.
export function isTimedReleaseVersionCompatible(
  show: Doc<"shows">,
  scheduledVersion: string,
): boolean {
  const currentVersion = showRefreshVersion(show);
  if (currentVersion === scheduledVersion) {
    return true;
  }

  let current: unknown;
  let scheduled: unknown;
  try {
    current = JSON.parse(currentVersion);
    scheduled = JSON.parse(scheduledVersion);
  } catch {
    return false;
  }

  if (
    !Array.isArray(current) ||
    !Array.isArray(scheduled) ||
    current.length !== scheduled.length ||
    (current.length !== 14 && current.length !== 15)
  ) {
    return false;
  }

  for (const index of TIMED_RELEASE_EXACT_INDICES) {
    if (current[index] !== scheduled[index]) {
      return false;
    }
  }

  if (current.length >= 15 && current[14] !== scheduled[14]) {
    return false;
  }

  // Index 3 is totalSeasons: tracking may monotonically increase it, never shrink it.
  if (current[3] !== scheduled[3]) {
    const previousSeasons = scheduled[3];
    const nextSeasons = current[3];
    if (
      (previousSeasons !== null &&
        (typeof previousSeasons !== "number" || !Number.isSafeInteger(previousSeasons))) ||
      typeof nextSeasons !== "number" ||
      !Number.isSafeInteger(nextSeasons) ||
      nextSeasons < Math.max(1, previousSeasons ?? 0)
    ) {
      return false;
    }
  }

  // Indices 4, 8, 10, 11, 12 are status and secondary IDs: only filling a missing value is allowed.
  for (const index of TIMED_RELEASE_FILL_ONLY_INDICES) {
    if (current[index] !== scheduled[index] && scheduled[index] !== null) {
      return false;
    }
  }

  return true;
}
