# ADR-0085: Multi-Season TMDB Absolute Episode Numbering Release Counts

## Status

Accepted

## Context

In early December 2026, production Home Watchlist resurfaced `One Piece` (`tmdb:tv:37854`) every night after the schedule-confidence job ran, showing `1180/2335 episodes` (`1155 LEFT`). Opening the detail page immediately cleared the card back to `1180/1180` until the next nightly run.

TMDB organizes `One Piece` into 23 regular seasons (`S1..S22` summing to `1155` episodes, `S23` with `25` episodes), while numbering each season continuously (`S23` contains episodes `1156..1180` rather than `1..25`). Because `One Piece` is `Returning Series`, ADR-0054's terminal-show complete hydration did not run; the reconciler hydrated only Season 23 and fell into the partial-hydration and summary release-count helpers:

- `getTmdbReleasedTvEpisodeCount(details)` computed `previousSeasonEpisodes (1155) + last_episode_to_air.episode_number (1180) = 2335`.
- `getTmdbReleasedEpisodeCountFromHydratedSeasons(...)` computed `previousSeasonEpisodes (1155) + Math.max(releasedInSeason (25), highestReleasedEpisodeNumber (1180)) = 2335`.
- `fetchTmdbDetailsWithAuth` took `Math.max(number_of_episodes (1180), releasedEpisodes (2335)) = 2335`, pushing both `releasedEpisodes: 2335` and `totalEpisodes: 2335` into Convex.

The same `previousSeasonEpisodes + lastEpisodeNumber` and `previousSeasonEpisodes + Math.max(releasedInSeason, highestReleasedEpisodeNumber)` assumptions also existed in `lib/api/normalize.ts` and `app/show/[id].tsx`, which could overcount mid-season releases for ongoing absolute-numbered shows.

## Decision

1. **Hydrated seasons count unique season episodes, never raw episode numbers.**
   In both `scripts/schedule-confidence.mjs` (`getTmdbReleasedEpisodeCountFromHydratedSeasons`) and `app/show/[id].tsx` (`releasedEpisodeCountForShowAction`), a partially hydrated regular season counts unique episodes in that season that are released (or undated with an episode number at or below the season's highest released episode number), and adds that count to `previousSeasonEpisodes`. This is invariant to season-local (`1..N`), continuous absolute (`1156..1180`), and gapped (`1..309`) TMDB numbering. When hydrated seasons cover `last_episode_to_air.season_number` (or a later released season), the hydrated count takes precedence over the summary estimate.

2. **Summary-only TMDB counts detect continuous absolute and gapped numbering.**
   In `scripts/schedule-confidence.mjs` and `lib/api/normalize.ts`, `getTmdbReleasedTvEpisodeCount(details)` checks `lastSeasonSummary.episode_count` when `previousSeasonEpisodes > 0`. If `lastEpisodeNumber > lastSeasonEpisodeCount`:
   - When `lastEpisodeNumber > previousSeasonEpisodes`, treat `lastEpisodeNumber` as an absolute episode number capped at `previousSeasonEpisodes + lastSeasonEpisodeCount`.
   - Otherwise (gapped season-local numbering), cap the season's contribution at `lastSeasonEpisodeCount`.

3. **Preserve ADR-0054 terminal complete-hydration detection.**
   `getTmdbSeasonNumbersToHydrate` continues to evaluate `terminalSummaryRisk` against the raw `previousSeasonEpisodes + lastEpisodeNumber` sum so terminal shows with absolute numbering (such as `Naruto: Shippuden`) still trigger full regular-season hydration under ADR-0054.

## Verification

- `npm run schedule-confidence:validate` covers One Piece (`1180` released/total, not `2335`), mid-season absolute numbering (`1183` released out of `1205`), season-2 absolute numbering where `episode_number <= episode_count` (`30`, not `55`), gapped season-local numbering, and preserves Naruto: Shippuden's 20-season terminal hydration check.
- `npx tsc --noEmit --pretty false`, `npm run lint`, and `npx convex dev --once --typecheck enable --tail-logs disable`.
- Production VPS run and live Home Watchlist verification confirm `One Piece` stays caught up (`1180/1180`) and off Home after nightly reconciliation.
