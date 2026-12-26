# ADR 0089. Keep known past releases separate from missing dates

## Context

Opening Details could hide an unwatched episode. The checklist counted
only episodes with dates, while progress included watches for episodes
whose dates were missing. On some ended series the next import would
then mark the viewer caught up.

## Decision

Use only the reviewed episode identities in the following regular seasons.
The worker, Details, watch actions and the iOS widget share the same evidence.

| Series | Season | Episodes without dates | Evidence |
| --- | --- | --- | --- |
| Phantom Investigators | 1 | 7–13 | October archive, TheTVDB 70800 and [international broadcasts](https://www.bigkids.tv/a-z/phantom-investigators) |
| Kafeneja Jonë (Our Cafe) | 2 | 18–22 | October archive and Cinemeta tt5102262, as in the shared catalogue |
| The Cramp Twins | 3 and 4 | 19 and 7 respectively | [TVMaze](https://www.tvmaze.com/shows/8911/the-cramp-twins/episodeguide) lists both stories by name |
| The Tom and Jerry Comedy Show | 1 | 11–12 and 14–30 | All 19 titles matched dated [TVMaze entries](https://www.tvmaze.com/shows/18964/the-tom-and-jerry-comedy-show/episodes) |
| The Tom and Jerry Show | 3 | 60 | [Apple TV lists Truffle Trouble](https://tv.apple.com/us/episode/truffle-trouble/umc.cmc.3yhtopes1yxn84523mihd9qxk) |

Check series, season, size, numbering and episode IDs before counting an
undated entry. Keep its date empty. Never schedule it or turn an old
count correction into a new release signal. Respect a supplied date.
A larger catalogue or a newly dated episode follows the usual return
logic. Missing dates elsewhere stay unknown, regardless of age, number
of watches or planned episode count.

## Verification

Exercise caught-up and active viewers sharing a series in both import
orders. Undo a dated episode, open Details, apply the import, and mark
it again. Repeat for a reviewed undated episode. Verify a partial
response cannot shrink the reviewed catalogue and a real later season
can still resume a completed series.
