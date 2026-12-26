# ADR 0087. Keep a verified stream available before its TV broadcast

## Context

[Paramount+](https://www.paramountplus.com/shows/video/ALVE01M4GR83VNECRRDFX0AD1TVZ5M/)
listed Dexter: Resurrection S2E9 on December 25, 2026. Schedule had that
episode on December 25 while TMDB used the December 27 broadcast date.
Opening Details lowered the released count from 19 to 18. The calendar
still showed one episode left, but its Watch button was disabled.

## Decision

Use the streaming day in the server and client season readers only when
the show, season, episode IDs, position, title and conflicting date match.
The exception starts at the December 25 slot already used on Schedule.
It expires at midnight UTC on December 28, once December 27 has begun
in every time zone. Keep the general one-day confirmation limit, the
nightly calendar and the original provider response intact. The correction
never edits a watch.

## Verification

Open the title at 18 of 19. Check that the released episode can be marked,
the next one remains pending, and Undo brings back the same episode. Reject
changed identities, dates or titles. Check Home again after returning from
Details and after a full reload.
