import type { TmdbSeasonDetails, TmdbShowDetails } from "./tmdb";

// Netflix confirms six episodes, January 14. TMDB's series total is 14
// (8 + 6), but its season response includes two extra empty placeholders.
// https://media.netflix.com/en/only-on-netflix/81024821
export const THREE_BODY_PROBLEM = 108545;
type Series = TmdbShowDetails & { external_ids?: { imdb_id?: string | null } };

// These released episodes have no date in TMDB. Match the complete regular
// season and each reviewed coordinate. An old show, a reported total or a
// viewer's watch marks are never sufficient evidence on their own.
type HistoricalSeason = {
  show: number;
  season: number;
  size: number;
  episodes: [number, number][];
};

const historicalSeasons = new Map<number, HistoricalSeason>([
  // The October archive and TheTVDB 70800 / Cinemeta tt5102262, also
  // checked in the worker's historicalCoverage. The US broadcast of
  // Phantom Investigators ended before the later international releases.
  [24579, { show: 13553, season: 1, size: 13, episodes: [
    [7, 501154], [8, 501155], [9, 501156], [10, 501157], [11, 501158], [12, 501159], [13, 501160],
  ] }],
  [159504, { show: 83615, season: 2, size: 22, episodes: [
    [18, 2394587], [19, 2394588], [20, 2394589], [21, 2394590], [22, 2394591],
  ] }],
  // The Cramp Twins. TVMaze 8911 episodes 486694 and 2593960.
  [9641, { show: 3003, season: 3, size: 19, episodes: [[19, 229086]] }],
  [9642, { show: 3003, season: 4, size: 7, episodes: [[7, 4685323]] }],
  // The Tom and Jerry Comedy Show. All 19 titles have dated entries on
  // https://www.tvmaze.com/shows/18964/the-tom-and-jerry-comedy-show/episodes
  [26202, { show: 14705, season: 1, size: 45, episodes: [
    [11, 526876], [12, 526886], [14, 526894], [15, 526895], [16, 526888],
    [17, 526896], [18, 526892], [19, 526889], [20, 526890], [21, 526870],
    [22, 526893], [23, 526891], [24, 526898], [25, 526899], [26, 526871],
    [27, 526900], [28, 526901], [29, 526897], [30, 526872],
  ] }],
  // https://tv.apple.com/us/episode/truffle-trouble/umc.cmc.3yhtopes1yxn84523mihd9qxk
  [146783, { show: 47480, season: 3, size: 78, episodes: [[60, 2792505]] }],
]);

const archiveDate = Date.parse("2026-12-26");
const historicalTotals = new Map([[13553, 13], [83615, 48], [3003, 52], [14705, 45], [47480, 325]]);

// Correcting old availability cannot announce a new episode. Any increase
// beyond the reviewed catalogue or a newly dated broadcast takes the usual
// release path, including a new season after a long hiatus.
export function isHistoricalCatalogue(
  show: { mediaType: string; tmdbId?: number; totalEpisodes?: number },
  latestReleaseAt?: number | null,
) {
  return show.mediaType === "tv" && !!show.tmdbId && !!show.totalEpisodes &&
    historicalTotals.get(show.tmdbId) === show.totalEpisodes &&
    (latestReleaseAt == null || latestReleaseAt < archiveDate);
}

export function reviewedUndatedEpisodes(tmdbId: number, season: TmdbSeasonDetails, now = Date.now()) {
  // TMDB's appended season can omit the ID supplied by the separate
  // season endpoint. Require the same episode identities in both shapes.
  // A conflicting season ID always disqualifies the match.
  const review = season.id === undefined && historicalTotals.has(tmdbId)
    ? Array.from(historicalSeasons.values()).find(s => s.show === tmdbId && s.season === season.season_number)
    : historicalSeasons.get(season.id);
  if (!review || review.show !== tmdbId || season.season_number !== review.season ||
      now < archiveDate || season.episodes?.length !== review.size) return;
  const episodes = season.episodes;
  if (episodes.some((e, i) => !Number.isSafeInteger(e.id) || e.id < 1 ||
      e.show_id !== tmdbId || e.season_number !== review.season ||
      e.episode_number !== i + 1) || new Set(episodes.map(e => e.id)).size !== review.size ||
      review.episodes.some(([n, id]) => episodes[n - 1].id !== id)) return;
  // A subsequently supplied date always wins, including a future date.
  return new Set(review.episodes.filter(([n]) => episodes[n - 1].air_date === null).map(([n]) => n));
}

// Paramount+ streams the finale on Friday before Showtime's Sunday airing.
// The reported US release window is midnight Pacific. TVMaze currently
// lists the Friday with no airtime and a noon UTC placeholder.
// https://tonights.tv/shows/dexter-resurrection/
// https://www.rottentomatoes.com/tv/dexter_resurrection/s02/e10
export const DEXTER_FINALE = {
  tmdbId: 259909, tvmazeId: 78665, imdbId: "tt33043892",
  seasonId: 479648, episodeId: 7784673, tvmazeEpisodeId: 3791179,
  name: "Now You See Me", streamingDay: "2027-01-01", broadcastDay: "2027-01-03",
  at: Date.parse("2027-01-01T08:00:00Z"),
} as const;

// A punctuation change or an editorial finale suffix is not a new story.
// The caller must also validate the provider IDs, coordinates and dates.
export function isFinaleTitle(value?: string | null) {
  const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  return !!value && plain(value.replace(/\s*\((?:season |series )?finale\)\s*$/i, "")) === plain(DEXTER_FINALE.name);
}

// The summary and season endpoints can be updated hours apart. Inspect
// positive pointers before the event store merges equal coordinates.
export function matchesDexterFinaleSummary(show: TmdbShowDetails, broadcastDay: string = DEXTER_FINALE.broadcastDay) {
  const d = DEXTER_FINALE;
  return show.id === d.tmdbId && [show.last_episode_to_air, show.next_episode_to_air].every(e =>
    !e || (e.id !== d.episodeId && !(e.season_number === 2 && e.episode_number === 10)) ||
    (e.id === d.episodeId && e.season_number === 2 && e.episode_number === 10 &&
      (e.show_id == null || e.show_id === d.tmdbId) && isFinaleTitle(e.name) &&
      (e.air_date === broadcastDay || ([d.broadcastDay, d.streamingDay].some(day => day === broadcastDay) &&
        (e.air_date === d.streamingDay || e.air_date === d.broadcastDay)))));
}

export function matchesDexterFinaleSeason(id: number, season: TmdbSeasonDetails, broadcastDay: string = DEXTER_FINALE.broadcastDay) {
  const d = DEXTER_FINALE;
  const e = season.episodes?.[9];
  return id === d.tmdbId && season.id === d.seasonId && season.season_number === 2 &&
    season.episodes?.length === 10 && e?.id === d.episodeId && e.show_id === id &&
    e.season_number === 2 && e.episode_number === 10 && isFinaleTitle(e.name) &&
    season.episodes.slice(0, 9).every((row, i) => row.show_id === id && row.season_number === 2 &&
      row.episode_number === i + 1 && Date.parse(row.air_date ?? "") < Date.parse(d.streamingDay)) &&
    (e.air_date === broadcastDay || (broadcastDay === d.broadcastDay && e.air_date === d.streamingDay));
}

export function reviewedSeasonSize(show: Series, season?: TmdbSeasonDetails) {
  if (show.id !== THREE_BODY_PROBLEM || show.external_ids?.imdb_id !== "tt13016388" ||
      show.number_of_episodes !== 14 || show.number_of_seasons !== 2 ||
      season?.season_number !== 2 || season.episodes?.length !== 8) return null;
  const regular = show.seasons?.filter(s => s.season_number > 0);
  if (regular?.length !== 2 || regular[0].season_number !== 1 || regular[0].episode_count !== 8 ||
      regular[1].season_number !== 2 || regular[1].id !== 558039 || regular[1].episode_count !== 8 ||
      (season.id != null && season.id !== regular[1].id)) return null;

  const date = "2027-01-14";
  const extra = [8325777, 8325778];
  const episodes = season.episodes;
  if (episodes.some((e, i) => e.show_id !== show.id || e.season_number !== 2 ||
      e.episode_number !== i + 1 || e.air_date !== date ||
      (i >= 6 && (e.id !== extra[i - 6] || e.name !== "Episode " + (i + 1) ||
        e.overview?.trim() || e.still_path || e.runtime || e.vote_count)))) return null;

  // A changed listing automatically retires this correction. Keep summary
  // pointers from inserting the placeholders again during reconciliation.
  const isExtra = (e: Series["last_episode_to_air"]) =>
    e?.season_number === 2 && (e.episode_number ?? 0) > 6;
  const last = show.last_episode_to_air;
  const next = show.next_episode_to_air;
  for (const e of [last, next]) {
    if (isExtra(e) && (e?.air_date !== date || e.id !== extra[(e.episode_number ?? 0) - 7])) return null;
  }
  return {
    show: {
      ...show,
      seasons: show.seasons?.map(s => s.season_number === 2 ? { ...s, episode_count: 6 } : s),
      last_episode_to_air: isExtra(last) ? episodes[5] : last,
      next_episode_to_air: isExtra(next) ? null : next,
    },
    season: { ...season, id: regular[1].id, episodes: episodes.slice(0, 6) },
  };
}

// AMC+ released the premiere before its December 30 linear broadcast.
// The ordinary confirmation rule covers at most one day. Keep that limit.
// https://www.amcglobalmedia.com/2026/12/17/anne-rices-mayfair-witches-salem-coven-casts-its-spell-early-arrives-on-amc-on-monday-december-21-ahead-of-its-december-30-premiere-on-amc/
export function reviewedStreamingPremiere(id: number, season: TmdbSeasonDetails, now = Date.now()) {
  if (id !== 207863 || season.season_number !== 3 || season.id !== 529586 ||
      now < Date.parse("2026-12-21T17:00:00Z") || now >= Date.parse("2026-12-30T00:00:00Z")) return season;
  const first = season.episodes?.[0];
  if (first?.show_id !== id || first.id !== 7929209 || first.season_number !== 3 ||
      first.episode_number !== 1 || first.air_date !== "2026-12-30" ||
      first.name !== "Salem Coven: Witch City") return season;
  return { ...season, episodes: [{ ...first, air_date: "2026-12-21" }, ...season.episodes!.slice(1)] };
}

// Paramount+ lists S2E9 on Dec 25, two days before the Sunday broadcast.
// Only bridge the observed conflict after the existing Schedule slot.
// https://www.paramountplus.com/shows/video/ALVE01M4GR83VNECRRDFX0AD1TVZ5M/
export function reviewedStreamingDates(id: number, season: TmdbSeasonDetails, now = Date.now()) {
  if (id !== 259909) return reviewedStreamingPremiere(id, season, now);
  if (season.season_number !== 2 || season.id !== 479648 || season.episodes?.length !== 10 ||
      now < Date.parse("2026-12-25T12:00Z") || now >= Date.parse("2026-12-28T00:00Z")) return season;
  const e = season.episodes[8];
  if (e?.id !== 7784671 || e.show_id !== id || e.season_number !== 2 || e.episode_number !== 9 ||
      e.name !== "Credit Where Credit is Due" || e.air_date !== "2026-12-27") return season;
  return { ...season, episodes: season.episodes.map((row, i) =>
    i === 8 ? { ...row, air_date: "2026-12-25" } : row) };
}
