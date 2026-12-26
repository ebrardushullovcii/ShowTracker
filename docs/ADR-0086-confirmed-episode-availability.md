# ADR 0086. Keep release timing and watched progress consistent

## Context

The calendar can know an episode’s precise airtime while the show page
receives only a date. Opening Details between midnight and the nightly
import used to publish a full season early. A second failure occurred after
publication when TVMaze listed just the premiere. Cleanup treated every
other episode in the verified batch as missing.

## Decision

- Reuse the same complete-season proof for release and cleanup. Preserve a
  sibling under the premiere provider only at the verified date, time and
  coordinate. A missing or moved listing invalidates that evidence.
- Honor the viewer’s airtime preference for progress. Accept an early watch
  only after a separate confirmation for that episode. Keep the record and
  its checkmark immediately. Count it toward released progress at airtime.
  A later postponement still requires the existing two-provider check.
- Reject a stale batch with an error so installed clients roll back their
  checkmarks. Keep an early watch during bulk clears. The viewer can still
  undo it individually. If the verified time moves, adjust the time used
  for progress and keep the original confirmation for recovery.
- A new date on a pending episode withdraws its old calendar entries in
  the same transaction. Retain the revised date for stale screens until
  that date or a newly verified timer. If a date was wrong, fresh evidence
  for that same episode can lift the hold once its original airtime passes.
  Re-arm only the surviving episodes of a partial season. Check the cache
  again when their timer fires. Remember which episodes actually aired in
  that batch. A delayed premiere cannot block those episodes, and restoring
  one listing cannot replace its siblings in Schedule. Explicit schedule
  removals and moves still take precedence.
  Include the held coordinates in the nightly import so a corrected
  earlier episode can be verified even if another release is newer.
  A conflicting count alone cannot identify the episode to restore.
  When Details discovers a reversal first, restore its calendar row in
  the same transaction and use the shared calendar while the viewer's
  projection catches up.
- Look for imminent broadcasts even before the nightly job runs and while
  another episode has an armed timer. For an unarmed slot already included
  in the released total, credit the confirmed watch once. Check membership
  in the dated episodes because a season can air out of order. Season sizes
  supplied by a viewer must match the stored total and can only affect
  that viewer’s progress. Limit this credit to the final season when the
  dated sequence has no gap and the confirmed episode and all subsequent
  episodes on that broadcast day have verified pending clocks. Bulk actions
  use the aired keys.
- A change on a different device can invalidate a loaded season. Use the
  existing count subscription to reload only an affected season. Keep
  count changes separate from local actions that have yet to finish.
- Keep shared watches out of the solo queue even when the shared page has
  yet to load. A verified return can supply timing evidence while a stored
  series status is stale.
- Use the [Netflix listing](https://media.netflix.com/en/only-on-netflix/81024821)
  for the two empty extra placeholders on 3 Body Problem season 2, and the
  [AMC+ premiere](https://www.amcglobalmedia.com/2026/12/17/anne-rices-mayfair-witches-salem-coven-casts-its-spell-early-arrives-on-amc-on-monday-december-21-ahead-of-its-december-30-premiere-on-amc/)
  for the early Mayfair Witches episode. These checks require the specific
  provider identities and conflicting dates. Preserve the global limits
  for unrelated titles.
- For Grey’s Anatomy, compare both providers’ historical season sizes and
  the viewer’s exact ranges. Count a combined story once only when the
  viewer has every part. Preserve the source coordinates and watch history.
  The first 466 positions have aired. When a viewer changes their progress
  and a verified gap remains, use the existing catch-up signal so later
  listings cannot hide that gap. The check excludes future episodes.
  If a catalog update falls back before that first correction, preserve the
  old count until the worker and database can apply both changes together.
- A viewer can undo a watch outside the seven-day window. Restore attention
  for the released gap on an active title after checking for upcoming rows.
  Do not use automatic corrections or imports as evidence of this intent.
  Shared and solo queues both require at least one watched episode.

## Verification and rollback

Exercise the provider import, publication, cleanup, next import, Details,
catch-up and Undo. Repeat with viewer order reversed. Include partial,
rescheduled and duplicate listings. Check both schedule read paths.

Deploy Convex before the nightly worker and compatible clients. On rollback,
restore matching clients and worker first. Retain readers for existing
watch metadata and in-flight jobs. Never reset progress to undo a deployment.
