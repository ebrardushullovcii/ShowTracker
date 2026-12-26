# ADR 0088. Time the Dexter finale to its streaming release

## Context

[TVMaze](https://www.tvmaze.com/shows/78665/dexter-resurrection) and
[Rotten Tomatoes](https://www.rottentomatoes.com/tv/dexter_resurrection/s02/e10)
list Dexter: Resurrection S2E10 for Friday, January 1, 2027. TMDB gives
the Sunday broadcast date. TVMaze supplies a blank airtime with a noon
UTC timestamp. The exact streaming hour is unconfirmed. The owner chose
the [reported](https://tonights.tv/shows/dexter-resurrection/) 3 AM Eastern
release window, 08:00 UTC or 09:00 in Belgrade.

## Decision

Use Friday at 08:00 UTC for this episode alone. The nightly import checks
both fresh provider listings, the series and episode identities, the
previous episodes, and either the known Sunday date or a corrected Friday
on TMDB. A different day, identity or conflicting clock retires this
override on the next import. Do not infer a time for other episodes.
Punctuation and an editorial finale suffix do not change a matching
episode ID. If an explicit Friday time replaces the reported hour,
use the listing itself. Keep a shifted Friday once aired if the same
episode identities and corresponding Sunday broadcast agree. Recheck
the calendar before using that time in Details. Both rules step aside
as soon as a later regular episode or season is present.
An empty or truncated response after release does not establish a
withdrawal. Preserve the published Friday fact during an outage even
when the verified hour or week changed.
Before publication, ignore a cached finale from a failed source when
computing availability. Keep a fresh replacement if available. This
prevents a withdrawn listing from becoming a release on the next run
merely because the cached hour has passed. Only a dated regular entry
can return control to the ordinary later-season path.
If the primary request fails, still check the streaming service listing.
With no fresh answer, preserve the existing calendar and any timer
without advancing the count. A fresh, complete and already aired stream
can retain the time previously accepted from both listings. A confirmed
withdrawal prunes the fallback day under both calendar keys.

Check the series summary before the season response can overwrite a
conflicting episode. If the streaming listing moves and the primary
provider still gives a future day, keep the episode on that day. A
completed viewer cannot keep a withdrawn time active for someone else.
Invalidate the old projected Schedule until its replacement is ready.
This still applies when the move is first reported after January 3.
Once the episode has appeared, a single Details refresh cannot lower the
released count on its own. The shared import handles the count, calendar
and watch credit in one transaction.

Keep one calendar entry and the existing version-checked timer. Recheck
the calendar before publishing. An outage alone cannot establish the
Friday clock or erase a verified release between Friday and Sunday.
Details uses the same slot, including for a viewer with no projection yet.
Keep early confirmation for a single episode and exclude the finale from
bulk actions until airtime. If a release is withdrawn, keep the mark
and move only the credit to the revised day. This also keeps an older
unwatched episode visible. No watch history is rewritten.

For a replacement with a day but no hour, retain the date marker across
UTC midnight. The three bulk removal actions accept an optional time
zone, sent only when the server returns this marker. Protect the mark
until the day starts both in UTC and locally. Older callers without a
time zone keep that protection through the last local midnight (UTC−12).
An individual undo remains available. A verified exact time always
uses its own clock. A later import must not replace the corrected day
with an earlier placeholder when both dates have passed. Keep local
protection even if that is the first import to report the withdrawal.
A new watch on a date with no hour becomes eligible at the same local
midnight as Home. The optional viewer time zone cannot bypass a known clock.
A later exact time extends the hold. Reinstating the verified stream
restores the original time.

The same rule applies if the first correction already has a later
clock, including an evening broadcast that crosses UTC midnight. The
worker uses matching episode and day evidence before considering
viewer counts. Keep the clock on Schedule outside the 24-hour window
for arming a timer. A fully elapsed replacement day can also clear a
later hold after the original postponement has been reversed.
The client can also exclude timed positions omitted from the confirmed
list. Those exclusions can only narrow a bulk removal, so a changed
episode name cannot cause an extra deletion before the next import.
Capture the exclusions when the sheet opens and combine them with any
new holds at confirmation. Crossing airtime cannot add a deletion.
Protect timed episodes even in unloaded seasons. Reject an expanded
range if it would remove more watches than the viewer confirmed.
Count distinct visible positions as the preview does, leaving imported
positions outside the known season bounds intact.
If the new finale clock is more than a day away, the unique shared
calendar entry already supersedes a stale viewer entry before arming.
If a date moves twice, shortening a date-only hold requires the worker
to match the replacement clock to a fresh primary day, episode and name.
An earlier placeholder alone cannot shorten the hold.

Deploy the additive schema and server before the worker or clients.
A rollback must keep the optional fields readable
for any clients and records that have already used them.

## Verification

Replay December 26 through January 3. Verify episode 9 stays available,
19 watched stays caught up until Friday at 09:00 in Belgrade, and opening
Details cannot hide the released episode. Check mark, Undo, paused and
unstarted viewers, stale timers, changed listings and provider failures.
Exercise a late correction with mixed viewing progress and bulk removals
before and after local midnight in New York and Honolulu.
