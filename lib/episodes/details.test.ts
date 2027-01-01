import assert from "node:assert/strict";
import test from "node:test";
import type { NormalizedEpisode, NormalizedSeason } from "../api/types";
import type { ArtImage } from "../media/types";
import {
  airCountdown, fittingLabel, isSavedAsWatched, revealedAfter, episodeArt, episodeBadge, episodeCode, episodeNeighbors, isSpoilerProtected, summarizeWatchHistory, watchAction,
  type EpisodeNeighbor,
} from "./details";

const episode = (seasonNumber: number, episodeNumber: number, extra: Partial<NormalizedEpisode> = {}): NormalizedEpisode => ({
  id: `${seasonNumber}:${episodeNumber}`, seasonNumber, episodeNumber, ...extra,
});
const season = (seasonNumber: number, count?: number): NormalizedSeason => ({
  seasonNumber,
  episodes: count === undefined ? undefined : Array.from({ length: count }, (_, at) => episode(seasonNumber, at + 1)),
});
const place = (beside: EpisodeNeighbor | null) =>
  beside && (beside.kind === "season" ? `season ${beside.seasonNumber}` : beside.episode.id);
const around = (seasons: NormalizedSeason[], at: [number, number], canLoad = true) => {
  const { previous, next } = episodeNeighbors(seasons, episode(...at), canLoad);
  return [place(previous), place(next)];
};

test("stepping follows the episodes and goes on into the seasons around them", () => {
  const seasons = [season(2, 2), season(1, 3), season(3, 1)];
  assert.deepEqual(around(seasons, [1, 2]), ["1:1", "1:3"]);
  assert.deepEqual(around(seasons, [1, 3]), ["1:2", "2:1"]);
  assert.deepEqual(around(seasons, [2, 1]), ["1:3", "2:2"]);
  assert.deepEqual(around(seasons, [1, 1]), [null, "1:2"]);
  assert.deepEqual(around(seasons, [3, 1]), ["2:2", null]);
});

test("stepping skips missing numbers and empty seasons, and asks for one that is not loaded", () => {
  const gap = { seasonNumber: 1, episodes: [episode(1, 5), episode(1, 1), episode(1, 3)] };
  assert.deepEqual(around([gap], [1, 3]), ["1:1", "1:5"]);
  assert.deepEqual(around([season(1, 1), season(2, 0), { seasonNumber: 3, episodeCount: 0 }, season(4, 1)], [1, 1]), [null, "4:1"]);
  assert.deepEqual(around([season(1), season(2, 1), season(3)], [2, 1]), ["season 1", "season 3"]);
  assert.deepEqual(around([season(1), season(2, 1), season(3)], [2, 1], false), [null, null]);
});

test("specials stay out of the run", () => {
  const seasons = [season(0, 2), season(1, 1)];
  assert.deepEqual(around(seasons, [0, 2]), ["0:1", null]);
  assert.deepEqual(around(seasons, [1, 1]), [null, null]);
});

test("spoilers stay covered until the episode is watched or that very one is revealed", () => {
  const at = (watched: boolean | null, key = "1:2") => ({ key, watched });
  assert.equal(isSpoilerProtected(at(false), null), true);
  assert.equal(isSpoilerProtected(at(true), null), false);
  assert.equal(isSpoilerProtected(at(null), null), true);
  assert.equal(isSpoilerProtected(at(false), "1:2"), false);
  assert.equal(isSpoilerProtected(at(false, "1:3"), "1:2"), true);
});

test("a mark still being saved uncovers nothing", () => {
  assert.equal(isSavedAsWatched("1:2", undefined), null);
  // Marked on screen, while the server's own list does not have it yet.
  assert.equal(isSpoilerProtected({ key: "1:2", watched: isSavedAsWatched("1:2", new Set(["1:1"])) }, null), true);
  assert.equal(isSpoilerProtected({ key: "1:2", watched: isSavedAsWatched("1:2", new Set(["1:1", "1:2"])) }, null), false);
});

test("unwatching or stepping on covers a revealed episode again", () => {
  const at = (watched: boolean | null, key = "1:2") => ({ key, watched });
  assert.equal(revealedAfter("1:2", at(true), at(false)), null);
  assert.equal(revealedAfter("1:2", at(false), at(false, "1:3")), null);
  assert.equal(revealedAfter("1:2", at(false), at(true)), "1:2");
  assert.equal(revealedAfter("1:2", at(null), at(false)), "1:2");
});

test("the button keeps to one line on a narrow phone and with large text", () => {
  const options = { label: "Watched 2× · Options", short: "Watched 2×" };
  assert.equal(fittingLabel(options, 166, 1), options.label);
  assert.equal(fittingLabel(options, 96, 1), options.short);
  assert.equal(fittingLabel(options, 166, 1.3), options.short);
});

test("watch dates come from the history, in order, and never from firstWatchedAt", () => {
  const [march, june] = [Date.UTC(2024, 2, 1), Date.UTC(2024, 5, 1)];
  // A rewatch sets watchedAt, and with it firstWatchedAt, to the latest time.
  const rewatched = { watchCount: 2, watchHistory: [june, march], firstWatchedAt: june, lastWatchedAt: june };
  assert.deepEqual(summarizeWatchHistory(rewatched), { count: 2, first: march, latest: june });
  assert.deepEqual(summarizeWatchHistory({ watchCount: 1, watchHistory: [march] }), { count: 1, first: march, latest: march });
});

test("marks without a date are counted and not made up", () => {
  const march = Date.UTC(2024, 2, 1);
  assert.deepEqual(summarizeWatchHistory({ watchCount: 3, watchHistory: [march] }), { count: 3, first: null, latest: march });
  assert.deepEqual(summarizeWatchHistory({ watchCount: 1, watchHistory: [] }), { count: 1, first: null, latest: null });
  assert.deepEqual(summarizeWatchHistory({ watchCount: 2, watchHistory: [0, march] }), { count: 2, first: null, latest: march });
  assert.equal(summarizeWatchHistory(null), null);
  assert.equal(summarizeWatchHistory(undefined), null);
});

test("badges and numbers", () => {
  assert.equal(episodeBadge(episode(1, 1), null, false), "Series premiere");
  assert.equal(episodeBadge(episode(2, 1), "standard", false), "Season premiere");
  assert.equal(episodeBadge(episode(2, 10), "finale", false), "Season finale");
  assert.equal(episodeBadge(episode(2, 5), "mid_season", false), "Midseason finale");
  assert.equal(episodeBadge(episode(1, 1), null, true), "Premiere");
  assert.equal(episodeBadge(episode(2, 5), "standard", false), null);
  assert.equal(episodeBadge(episode(0, 1), "finale", false), null);
  assert.equal(episodeCode(episode(2, 5), false), "S2 · E5");
  assert.equal(episodeCode(episode(1, 5), true), "E5");
});

test("the countdown goes by the clock when there is one, and by the day when not", () => {
  const now = new Date(2026, 0, 10, 9, 0).getTime();
  const at = (day: number, hour: number, minute = 0) => new Date(2026, 0, day, hour, minute).getTime();
  assert.equal(airCountdown({ scheduledAt: at(10, 9, 20) }, now), "In 20 min");
  assert.equal(airCountdown({ scheduledAt: at(10, 21) }, now), "In 12 h");
  assert.equal(airCountdown({ scheduledAt: at(11, 21) }, now), "Tomorrow");
  assert.equal(airCountdown({ scheduledAt: at(11, 1) }, at(10, 23)), "In 2 h");
  assert.equal(airCountdown({ airDate: "2026-01-15" }, now), "In 5 days");
  assert.equal(airCountdown({ airDate: "2026-01-11" }, at(10, 23)), "Tomorrow");
  assert.equal(airCountdown({ airDate: "2026-01-10" }, now), null);
  assert.equal(airCountdown({}, now), null);
  assert.equal(airCountdown({ airDate: "2026-01-10", postponedUntil: at(17, 0) }, now), "In 7 days");
});

test("the watch button says what a tap does", () => {
  const out = { isReleased: true, stateLabel: "Released" };
  const base = { watched: false, progress: "ready" as const, isUpdating: false, availability: out };
  assert.deepEqual(watchAction(base), { kind: "mark", label: "Mark watched", short: "Mark seen", disabled: false });
  assert.equal(watchAction({ ...base, watched: true }).label, "Watched · Options");
  assert.equal(watchAction({ ...base, watched: true, watchCount: 3 }).label, "Watched 3× · Options");
  assert.equal(watchAction({ ...base, isUpdating: true }).disabled, true);
  assert.equal(watchAction({ ...base, progress: "loading" }).disabled, true);
  assert.equal(watchAction({ ...base, progress: "failed" }).kind, "retry");
  const later = { isReleased: false, stateLabel: "Release unknown" };
  assert.deepEqual(watchAction({ ...base, availability: later }), { kind: "unavailable", label: "Release unknown", short: "Release unknown", disabled: true });
  assert.equal(watchAction({ ...base, availability: { ...later, canMarkEarly: true } }).kind, "early");
  assert.equal(watchAction({ ...base, watched: true, availability: later }).kind, "options");
});

const still = (id: string): ArtImage => ({ id, kind: "still", path: id, aspect: 16 / 9, label: id });

test("the still at the top is not in the gallery as well", () => {
  const own = episode(1, 1, { stillUrl: "https://image.tmdb.org/t/p/w780/own.jpg" });
  const art = episodeArt(own, {}, { stillPath: "/own.jpg", stills: [still("/a.jpg"), still("/own.jpg")] });
  assert.equal(art.still?.id, "/own.jpg");
  assert.deepEqual(art.gallery.map((item) => item.id), ["/a.jpg"]);
  assert.deepEqual(episodeArt(own, {}, { stillPath: "/own.jpg", stills: [still("/own.jpg")] }).gallery, []);
  assert.equal(episodeArt(own, {}, null).still?.id, "/own.jpg");
});

test("the title's own artwork is no still of an episode", () => {
  const show = { backdropUrl: "https://s4.anilist.co/banner.jpg", posterUrl: "https://s4.anilist.co/cover.jpg" };
  for (const stillUrl of [undefined, show.backdropUrl, show.posterUrl]) {
    const art = episodeArt(episode(1, 1, { stillUrl }), show, null);
    assert.equal(art.still, null);
    assert.equal(art.fallbackUrl, show.backdropUrl);
  }
  assert.equal(episodeArt(episode(1, 1, { stillUrl: show.backdropUrl }), show, { stillPath: "/real.jpg", stills: [] }).still?.id, "/real.jpg");
});

test("during a rewatch the button marks an episode again, and afterwards offers its options", () => {
  const base = { watched: true, progress: "ready" as const, isUpdating: false, availability: { isReleased: true, stateLabel: "Released" } };
  assert.deepEqual(watchAction({ ...base, rewatch: "pending", watchCount: 2 }), { kind: "rewatch", label: "Mark rewatched", short: "Rewatch", disabled: false });
  assert.deepEqual(watchAction({ ...base, rewatch: "done", watchCount: 2 }), { kind: "options", label: "Rewatched 2× · Options", short: "Rewatched 2×", disabled: false });
  assert.equal(watchAction({ ...base, rewatch: "pending", isUpdating: true }).kind, "saving");
  // Unwatched on another device meanwhile: it is an ordinary first watch again.
  assert.equal(watchAction({ ...base, watched: false, rewatch: "pending" }).kind, "mark");
});
