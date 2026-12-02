# Decision Map

- [ADR-0080](ADR-0080-account-deletion.md): confirmed, caller-scoped account deletion uses bounded jobs and a final sweep after old access tokens expire.
- [ADR-0084](ADR-0084-native-views-and-watchlist-widget.md): iOS system tabs, native tracking actions, and a local snapshot for the Watchlist widget.
- [ADR-0085](ADR-0085-tmdb-absolute-season-release-counts.md): multi-season TMDB absolute and gapped episode numbering never adds prior-season counts onto absolute episode numbers in summary, reconciler, or detail release counts.

ADRs are the durable memory for architectural and behavior decisions. This map groups them so agents can find the relevant history quickly.

For Home, Watchlist, Schedule, release availability, provider matching, duplicate collapse, route IDs, schedule cache, and user projections, ADRs are the long-term memory that prevents repeating old debugging loops. Do not delete, summarize away, or bypass them just because the implementation is now easier to inspect.

## Start Here For Risky Work

For Home, Watchlist, Schedule, release availability, provider matching, duplicate collapse, route IDs, schedule cache, user projections, or the SQLite reconciliation boundary, read the relevant ADRs before editing code. Add an ADR for a new or revised durable decision; cite an existing ADR when restoring its intended behavior.

When the user says a production issue happened before, search this map and the ADRs by symptom and title before designing a fix:

```bash
rg -n "same-day|duplicate|stale|future-only|remainingEpisodes|newEpisodeSignalAt|projection|provider|scheduleCache|watchlist|Home" docs/ADR-*.md
```

Use ADRs to recover the behavior contract and edge cases. Use current code and production data to confirm the present failure mode.

Most frequently relevant:

- [ADR-0010](ADR-0010-user-schedule-projections.md): user-specific schedule projections.
- [ADR-0017](ADR-0017-auto-paused-release-availability.md): auto-paused release availability.
- [ADR-0018](ADR-0018-provider-schedule-episode-numbering.md): provider episode numbering.
- [ADR-0019](ADR-0019-home-schedule-signal-recency.md): Home schedule signal recency.
- [ADR-0020](ADR-0020-same-day-watched-schedule-duplicates.md): same-day watched duplicates.
- [ADR-0021](ADR-0021-provider-cache-total-pruning.md): provider-verified cache total pruning.
- [ADR-0022](ADR-0022-home-feed-pagination-stability.md): Home feed pagination stability.
- [ADR-0023](ADR-0023-adjacent-date-watched-schedule-duplicates.md): adjacent-date watched duplicates.
- [ADR-0024](ADR-0024-home-watchlist-tab-return-stability.md): Home Watchlist tab return stability.
- [ADR-0025](ADR-0025-tmdb-auth-fallback-schedule-maintenance.md): TMDB auth fallback for schedule maintenance.
- [ADR-0026](ADR-0026-detail-watchable-progress.md): detail watchable progress denominator.
- [ADR-0027](ADR-0027-home-caught-up-schedule-signal-guard.md): Home caught-up schedule signal guard.
- [ADR-0028](ADR-0028-detail-rail-performance-windowing.md): detail rail performance windowing.
- [ADR-0029](ADR-0029-positive-backlog-release-freshness.md): positive released backlog and provider freshness stamps.
- [ADR-0030](ADR-0030-terminal-total-watchlist-backlog.md): terminal totals preserve watchlist backlog.
- [ADR-0031](ADR-0031-watched-anchor-schedule-counts.md): watched anchors suppress stale schedule counts.
- [ADR-0032](ADR-0032-terminal-total-release-denominator-guard.md): terminal totals do not override positive released counts.
- [ADR-0033](ADR-0033-tmdb-upcoming-date-conflicts.md): TMDB upcoming date conflicts prune stale schedule rows.
- [ADR-0034](ADR-0034-same-day-multi-episode-schedule.md): same-day multi-episode drops preserve adjacent episodes and display top-down.
- [ADR-0035](ADR-0035-schedule-confidence-run-resilience.md): schedule-confidence run resilience keeps daily refreshes moving through git/provider stalls.
- [ADR-0036](ADR-0036-terminal-imported-backlog-metadata.md): terminal imported backlog needs provider metadata confirmation before defeating sparse-old capping.
- [ADR-0037](ADR-0037-provider-disappeared-episode-pruning.md): provider rows that disappear upstream are pruned from SQLite and schedule cache.
- [ADR-0038](ADR-0038-provider-backed-returning-season-drops.md): provider-backed returning season drops defeat sparse-old release capping.
- [ADR-0039](ADR-0039-recent-home-schedule-count-evidence.md): recent Home schedule-count evidence backs cached schedule signals after day rollover.
- [ADR-0040](ADR-0040-returning-season-local-release-counts.md): exact watched anchors let returning season-local provider rows repair released counts.
- [ADR-0041](ADR-0041-hydrated-season-stale-alias-pruning.md): hydrated TMDB season details prune stale cache aliases before they inflate Home.
- [ADR-0042](ADR-0042-terminal-hydrated-season-watchable-counts.md): terminal hydrated seasons prevent raw catalog totals from reactivating caught-up rows.
- [ADR-0043](ADR-0043-complete-hydration-release-count-authority.md): complete hydration and dense provider rows are authoritative over summary/raw-total release inflation.
- [ADR-0044](ADR-0044-tv-time-gdpr-import.md): official TV Time GDPR ZIPs are parsed locally through an allowlist and merged idempotently into authenticated tracking state.
- [ADR-0045](ADR-0045-tv-time-tv-catalog-priority.md): TV Time show imports prefer the regular TV catalog and use anime providers only as fallback.
- [ADR-0046](ADR-0046-tv-time-exported-runtime.md): TV Time imports preserve exported episode runtime and use provider runtime only as fallback.
- [ADR-0047](ADR-0047-provider-episode-runtime-authority.md): exact provider episode runtime outranks show-level and archived runtime during import and normal tracking.
- [ADR-0048](ADR-0048-watch-stats-cache-invalidation.md): tracking aggregate changes invalidate materialized statistics, and bulk import rebuilds them once after completion. Revised by ADR-0068.
- [ADR-0049](ADR-0049-import-history-statistics.md): statistics count all stored watch history while provider-bounded progress continues to protect Home and release projections.
- [ADR-0068](ADR-0068-stats-rebuild-off-request-path.md): Profile statistics come only from the cached row; tracking marks it stale and a paged background action rebuilds it.
- [ADR-0050](ADR-0050-tv-time-episode-reconciliation.md): TV Time imports reconcile whole-show episode catalogues with provenance and isolate uncertain records from provider progress.
- [ADR-0051](ADR-0051-unmatched-import-episode-policy.md): unmatched TV Time episodes are reported and omitted instead of being retained as invisible account history.
- [ADR-0054](ADR-0054-terminal-provider-count-and-projection-repair.md): complete terminal TMDB counts and exact bounded projection repair prevent provider catalogue inflation from reactivating caught-up shows.
- [ADR-0057](ADR-0057-caught-up-schedule-alias-signal-boundary.md): caught-up projections reject cached provider aliases released no later than the user's last watch.
- [ADR-0058](ADR-0058-canonical-provider-alias-coordinates.md): provider aliases keep precise release timing while projections use the tracked TMDB episode coordinates.
- [ADR-0064](ADR-0064-elided-episode-name-alias-evidence.md): elided or prefix-truncated episode names count as cross-provider alias evidence for tracked TMDB coordinates.
- [ADR-0066](ADR-0066-bottom-home-section-scroll-loading.md): the last Home section, Haven't started, loads more on scroll; each secondary section uses its own query limit.

## Navigation

| ADR | Decision |
| --- | --- |
| [ADR-0001](ADR-0001-overlay-detail-routes.md) | Show details use overlay detail routes for in-app navigation while preserving direct URL support. |

## Convex Cost And Projection Shape

| ADR | Decision |
| --- | --- |
| [ADR-0003](ADR-0003-tracked-metadata-refresh-cost-gate.md) | Tracked metadata refresh skips broad user-library aggregate repair while preserving show-level projection refresh. |
| [ADR-0004](ADR-0004-tracked-ids-projection-read.md) | Discover and Recommendations read tracked identity state from feed projections instead of N+1 show hydration. |
| [ADR-0010](ADR-0010-user-schedule-projections.md) | Schedule reads use compact user-specific projections with guarded fallback behavior. |
| [ADR-0011](ADR-0011-schedule-projection-fallback-diagnostics.md) | Projection fallback diagnostics make missing/stale projection coverage visible. |
| [ADR-0013](ADR-0013-server-owned-watchable-count-repair.md) | Watchable count repair remains server-owned and bounded. |
| [ADR-0014](ADR-0014-narrow-projection-repair-trigger.md) | Projection repair triggers stay narrow instead of broad reactive rebuilds. |

## Schedule, Release, And Provider Matching

| ADR | Decision |
| --- | --- |
| [ADR-0002](ADR-0002-watchlist-schedule-cache-bridge.md) | Home can use same-day schedule-cache facts as watchlist attention while provider matching stays conservative. |
| [ADR-0082](ADR-0082-watchlist-episode-alerts.md) | iOS episode alerts use the Home Watchlist's episode availability timing and existing schedule facts. |
| [ADR-0083](ADR-0083-page-and-dialog-layout.md) | Phone pages use shared side margins. Centered dialogs share a frame and use width caps by purpose. |
| [ADR-0005](ADR-0005-server-owned-schedule-refresh.md) | Server-owned schedule refresh owns freshness and prunes moved cache rows. |
| [ADR-0006](ADR-0006-clear-stale-release-signals.md) | Server reconciliation clears stale release signals when trusted facts say the user is caught up. |
| [ADR-0007](ADR-0007-prune-stale-title-schedule-rows.md) | Provider-backed break-week moves prune stale same-title schedule rows. |
| [ADR-0008](ADR-0008-utc-overnight-scheduler-window.md) | Scheduled maintenance runs after UTC day rollover. |
| [ADR-0009](ADR-0009-home-watchlist-released-progress.md) | Home watchlist released progress counts use released, not merely total, episode facts. |
| [ADR-0012](ADR-0012-tmdb-bearer-and-autopause-fully-watched-guard.md) | TMDB bearer auth and fully watched auto-pause guards preserve release/status correctness. |
| [ADR-0015](ADR-0015-preserve-imported-remaining-release-floor.md) | Imported remaining release floors are preserved until trusted facts replace them. |
| [ADR-0016](ADR-0016-provider-date-conflict-release-authority.md) | Provider date conflicts use release-authority rules instead of broad fallback. |
| [ADR-0017](ADR-0017-auto-paused-release-availability.md) | Auto-paused titles can surface again when reliable released content exists. |
| [ADR-0018](ADR-0018-provider-schedule-episode-numbering.md) | Schedule rows preserve trusted provider episode numbering. |
| [ADR-0019](ADR-0019-home-schedule-signal-recency.md) | Home schedule signals use recency rules to avoid stale attention rows. |
| [ADR-0020](ADR-0020-same-day-watched-schedule-duplicates.md) | Same-day watched schedule duplicates collapse without hiding real unwatched content. |
| [ADR-0021](ADR-0021-provider-cache-total-pruning.md) | Provider-verified totals can prune stale cache rows safely. |
| [ADR-0022](ADR-0022-home-feed-pagination-stability.md) | Home holds resolved feed pages during pagination refetches so section expansion does not collapse. |
| [ADR-0023](ADR-0023-adjacent-date-watched-schedule-duplicates.md) | Adjacent-date watched schedule duplicates collapse when providers disagree by one day. |
| [ADR-0024](ADR-0024-home-watchlist-tab-return-stability.md) | Home keeps the last Watchlist view stable while users visit Schedule and return. |
| [ADR-0025](ADR-0025-tmdb-auth-fallback-schedule-maintenance.md) | TMDB auth fallback keeps provider facts flowing for schedule maintenance. |
| [ADR-0026](ADR-0026-detail-watchable-progress.md) | Detail progress uses released/watchable denominators while catalog totals and upcoming rows remain visible. |
| [ADR-0027](ADR-0027-home-caught-up-schedule-signal-guard.md) | Home hides caught-up active rows when schedule counts prove the remaining episodes are future-only. |
| [ADR-0028](ADR-0028-detail-rail-performance-windowing.md) | Detail quick rails render a fixed-width virtual window while status labels update optimistically. |
| [ADR-0029](ADR-0029-positive-backlog-release-freshness.md) | Home treats fresh positive released backlog as actionable and client payloads without release facts do not freshen provider metadata. |
| [ADR-0030](ADR-0030-terminal-total-watchlist-backlog.md) | Terminal TV/anime totals preserve Home backlog when stale released counts collapse to zero. |
| [ADR-0031](ADR-0031-watched-anchor-schedule-counts.md) | Watched episode anchors suppress stale Home schedule counts and widened totals repair affected aggregates. |
| [ADR-0032](ADR-0032-terminal-total-release-denominator-guard.md) | Terminal raw totals rescue missing release counts but do not override positive released/watchable denominators. |
| [ADR-0033](ADR-0033-tmdb-upcoming-date-conflicts.md) | TMDB-tracked future date conflicts prefer TMDB's same-number next date so stale schedule rows can be pruned. |
| [ADR-0034](ADR-0034-same-day-multi-episode-schedule.md) | Same-day multi-episode drops preserve adjacent provider episodes and display grouped top-down. |
| [ADR-0035](ADR-0035-schedule-confidence-run-resilience.md) | Schedule-confidence runs continue on a valid checkout when git update fails and provider requests time out instead of hanging the full run. |
| [ADR-0036](ADR-0036-terminal-imported-backlog-metadata.md) | Terminal imported backlog needs provider metadata confirmation before sparse-old capping can collapse it. |
| [ADR-0037](ADR-0037-provider-disappeared-episode-pruning.md) | Provider rows that disappear upstream are pruned from SQLite and schedule cache. |
| [ADR-0038](ADR-0038-provider-backed-returning-season-drops.md) | Provider-backed returning season drops defeat sparse-old release capping. |
| [ADR-0039](ADR-0039-recent-home-schedule-count-evidence.md) | Home's schedule-count guard includes recent schedule evidence matching cached signal lookback. |
| [ADR-0040](ADR-0040-returning-season-local-release-counts.md) | Exact watched anchors let returning season-local provider rows repair released counts. |
| [ADR-0041](ADR-0041-hydrated-season-stale-alias-pruning.md) | Hydrated TMDB season details prune stale cache aliases before they inflate Home. |
| [ADR-0042](ADR-0042-terminal-hydrated-season-watchable-counts.md) | Terminal hydrated seasons prevent raw catalog totals from reactivating caught-up rows. |
| [ADR-0043](ADR-0043-complete-hydration-release-count-authority.md) | Complete hydration and dense provider rows are authoritative over summary/raw-total release inflation. |
| [ADR-0044](ADR-0044-tv-time-gdpr-import.md) | Official TV Time GDPR ZIPs are parsed locally through an allowlist and merged idempotently into authenticated tracking state. |
| [ADR-0045](ADR-0045-tv-time-tv-catalog-priority.md) | TV Time show imports prefer the regular TV catalog and use anime providers only as fallback. |
| [ADR-0046](ADR-0046-tv-time-exported-runtime.md) | TV Time imports preserve exported episode runtime and use provider runtime only as fallback. |
| [ADR-0047](ADR-0047-provider-episode-runtime-authority.md) | Exact provider episode runtime outranks show-level and archived runtime during import and normal tracking. |
| [ADR-0048](ADR-0048-watch-stats-cache-invalidation.md) | Tracking aggregate changes invalidate materialized statistics, and bulk import rebuilds them once after completion. |
| [ADR-0049](ADR-0049-import-history-statistics.md) | Statistics count all stored watch history while provider-bounded progress continues to protect Home and release projections. |
| [ADR-0050](ADR-0050-tv-time-episode-reconciliation.md) | TV Time imports reconcile whole-show episode catalogues with provenance and isolate uncertain records from provider progress. |
| [ADR-0051](ADR-0051-unmatched-import-episode-policy.md) | Unmatched TV Time episodes are reported and omitted instead of being retained as invisible account history. |
| [ADR-0052](ADR-0052-canonical-import-storage-contract.md) | Imported episodes persist canonical/source identity and match provenance without historical-only or source-special flags. |
| [ADR-0053](ADR-0053-provider-spanning-tv-time-import.md) | TV Time imports flatten season groups, score provider catalogues by episode coverage, and split combined source histories across verified companion shows. |
| [ADR-0054](ADR-0054-terminal-provider-count-and-projection-repair.md) | Complete terminal TMDB counts and exact bounded projection repair prevent provider catalogue inflation from reactivating caught-up shows. |
| [ADR-0055](ADR-0055-multilingual-tv-time-provider-identity.md) | TV Time imports use hydrated multilingual provider identity and narrowly verified episode aliases without counting split parts as rewatches. |
| [ADR-0056](ADR-0056-tv-time-resolution-retries.md) | TV Time imports retry empty provider resolutions at lower concurrency so transient request pressure is not reported as missing metadata. |
| [ADR-0057](ADR-0057-caught-up-schedule-alias-signal-boundary.md) | Caught-up projections reject cached provider aliases released no later than the user's last watch. |
| [ADR-0058](ADR-0058-canonical-provider-alias-coordinates.md) | Provider aliases keep precise release timing while projections use the tracked TMDB episode coordinates. |
| [ADR-0059](ADR-0059-watching-with-others.md) | Watching with others is an orthogonal synced Home section with optional normalized companion names; it does not widen the existing status enum or participate in auto-pause. |
| [ADR-0060](ADR-0060-caught-up-shared-watch-visibility.md) | Caught-up shared watches keep their people metadata but leave Home until an episode is actionable under the configured airtime mode. |
| [ADR-0062](ADR-0062-explicit-watching-before-first-episode.md) | Superseded by ADR-0063 after clarification of unstarted Home placement. |
| [ADR-0063](ADR-0063-new-shows-start-in-backlog.md) | Add saves directly to Haven't started; regular Watching requires actual episode progress. |
| [ADR-0064](ADR-0064-elided-episode-name-alias-evidence.md) | Elided or prefix-truncated episode names count as cross-provider alias evidence for tracked TMDB coordinates. |
| [ADR-0078](ADR-0078-cross-provider-numbering-release-count.md) | A dense tracked TMDB catalogue caps released counts; old cross-provider numbering drift cannot add phantom episodes. |

| [ADR-0065](ADR-0065-bounded-confirmed-release-timing.md) | Bounded VPS-only intraday verification of exact release-date conflicts, with paginated corrections and no idle Convex work. |
| [ADR-0066](ADR-0066-bottom-home-section-scroll-loading.md) | Haven't started, the last Home section, loads more on scroll instead of Show more; secondary sections use their own query limits. |
| [ADR-0067](ADR-0067-franchise-sync-requires-tracking.md) | Anime franchise relation sync only extends franchises the user already tracks; viewing an anime never adds it. |
| [ADR-0068](ADR-0068-stats-rebuild-off-request-path.md) | Profile statistics are read from the cached row only; tracking marks it stale and a paged background action rebuilds it. |
| [ADR-0069](ADR-0069-fresh-schedule-catalogue-evidence.md) | Fresh VPS catalogues prune orphan schedule-cache entries; unconfirmed placeholders cannot create actionable releases. |
| [ADR-0070](ADR-0070-caught-up-detail-opens-at-end.md) | Fully watched shows open the detail page with seasons collapsed and the quick rail at the caught-up card; mobile web swipe actions slide in attached to the card edge. |
| [ADR-0071](ADR-0071-web-auth-ticket-pages.md) | Web sign-in and register use the landing page's ticket design as plain DOM; native keeps its React Native auth screens; both share the auth form hooks. |
| [ADR-0072](ADR-0072-unwatch-episode-and-later.md) | Unwatching an episode can also unwatch every later watched episode of the title, server-side and across unloaded seasons; specials and other franchise titles are untouched. |

- [ADR-0073](ADR-0073-show-sharing-exports.md): share public catalogue snapshots through one preview with text, images, and self-contained recipient files.
- [ADR-0074](ADR-0074-text-and-image-sharing-only.md): remove downloadable recipient HTML and retain fourteen text and image formats.
- [ADR-0075](ADR-0075-playable-sharing-links.md): Choose together creates public playable links with temporary choices and a final result.
- [ADR-0076](ADR-0076-link-only-game-creator.md): This or that is a link-only game creator; remove shortlist and image exports from game setup.

- [ADR-0077](ADR-0077-schedule-database-io.md): lossless watched-coordinate summaries and shared schedule-bucket batching reduce recurring database I/O while preserving release matching.
- [ADR-0079](ADR-0079-auth-sessions-across-deployment-moves.md): retain browser refresh-token access across backend moves and explicitly restore share-expiry schedules.

- [ADR-0080](ADR-0080-account-deletion.md): bounded account deletion removes owned data and authentication records while preserving shared catalogues.
- [ADR-0081](ADR-0081-account-approval.md): new accounts require owner approval; existing accounts retain access and the owner dashboard uses server-configured user IDs.

## Guidance policy

- [ADR-0061](ADR-0061-minimal-agent-guidance.md): retain decisions, remove process scaffolding, and document decisions rather than every patch.

## Rule For New ADRs

Explain the context, decision, and why it was chosen. Include provider assumptions, edge cases, verification, or rollback details when they matter to the decision. Avoid a mandatory template for every fix.
