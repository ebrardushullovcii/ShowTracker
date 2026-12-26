import type { TmdbSeasonDetails, TmdbShowDetails } from "./tmdb";

// Netflix confirms six episodes, January 14. TMDB's series total is 14
// (8 + 6), but its season response includes two extra empty placeholders.
// https://media.netflix.com/en/only-on-netflix/81024821
export const THREE_BODY_PROBLEM = 108545;
type Series = TmdbShowDetails & { external_ids?: { imdb_id?: string | null } };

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
