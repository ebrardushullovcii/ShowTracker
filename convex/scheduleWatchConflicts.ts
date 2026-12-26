import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalQuery } from "./_generated/server";
import { enrolledViewer, futureDay, readConflict, type Conflict } from "./lib/futureWatch";
import { requestTmdb, type TmdbSeasonDetails, type TmdbShowDetails } from "../lib/api/tmdb";
import { requestTvMaze, type TvMazeShow, type TvMazeEpisode } from "../lib/api/tvmaze";

export const candidates = internalQuery({
  args: {},
  handler: async (ctx): Promise<Conflict[]> => {
    const userId = await enrolledViewer(ctx);
    if (!userId) return [];
    const today = new Date(Date.now()).toISOString().slice(0, 10);
    // The projection writer bounds the entire window to 1,000 rows. Check
    // exact coordinates only, never a user's full episode history.
    const events = await ctx.db.query("userScheduleEvents")
      .withIndex("by_user_date", q => q.eq("userId", userId).gte("date", today)).take(1000);
    const matches: Conflict[] = [];
    for (const event of events) {
      const conflict = await readConflict(ctx, userId, event);
      if (conflict) matches.push(conflict.key);
    }
    return matches;
  },
});

type TmdbListing = TmdbShowDetails & {
  external_ids?: { imdb_id?: string; tvdb_id?: number };
  [season: `season/${number}`]: TmdbSeasonDetails;
};
type MazeListing = TvMazeShow & { _embedded?: { episodes?: TvMazeEpisode[] } };

export function confirmFutureWatch(key: Conflict, tmdb: TmdbListing, maze: MazeListing, now: number) {
  const ids = tmdb.external_ids;
  const other = maze.externals;
  const links = [[ids?.imdb_id, other?.imdb, key.imdbId], [ids?.tvdb_id, other?.thetvdb, key.tvdbId]];
  // Require a shared identifier and reject any conflicting identifier in the
  // tracked catalogue, even if the two external sources agree with each other.
  if (tmdb.id !== key.tmdbId || maze.id !== key.tvmazeId ||
      !links.some(([a, b]) => a && a === b) ||
      links.some(values => new Set(values.filter(Boolean)).size > 1) || !futureDay(key.date, now)) return null;
  const season = tmdb[`season/${key.season}`];
  const primary = season?.episodes?.filter(e => e.season_number === key.season && e.episode_number === key.episode);
  const episodes = maze._embedded?.episodes;
  const secondary = episodes?.filter(e => e.season === key.season && e.number === key.episode);
  const next = tmdb.next_episode_to_air;
  const last = tmdb.last_episode_to_air;
  if ((last?.season_number === key.season && last.episode_number === key.episode) ||
      (next?.season_number === key.season && next.episode_number === key.episode && next.air_date !== key.date) ||
      season?.season_number !== key.season || primary?.length !== 1 || secondary?.length !== 1 ||
      (key.providerEpisodeId !== null && key.providerEpisodeId !== "tmdb-episode:" + primary[0].id) ||
      primary[0].air_date !== key.date || secondary[0].airdate !== key.date ||
      (secondary[0].airstamp && !(Date.parse(secondary[0].airstamp) > now))) return null;

  // Only the next regular episode can prove the old released total is one
  // too high. Season sizes use TMDB numbering, not TVMaze's historical count.
  let releasedBefore: number | null = null;
  const previous = tmdb.seasons?.filter(s => s.season_number > 0 && s.season_number < key.season);
  const mazeLast = episodes?.filter(e => e.season > 0 && e.number > 0 && e.airdate && e.airdate < key.date).slice(-1)[0];
  if (next?.season_number === key.season && next.episode_number === key.episode && next.air_date === key.date &&
      previous?.length === key.season - 1 && previous.every((s, i) => s.season_number === i + 1 &&
        Number.isSafeInteger(s.episode_count) && s.episode_count! > 0) &&
      last?.air_date && Date.parse(last.air_date) < now && mazeLast &&
      last.season_number === mazeLast.season && last.episode_number === mazeLast.number &&
      (key.episode === 1
        ? last.season_number === key.season - 1 && last.episode_number === previous[previous.length - 1]?.episode_count
        : last.season_number === key.season && last.episode_number === key.episode - 1)) {
    releasedBefore = previous.reduce((n, s) => n + s.episode_count!, key.episode - 1);
  }
  return { releasedBefore };
}

// Isolated from the nightly writer and app requests. Provider failures leave
// history alone and are retried on the next pass. No identity leaves Convex.
export const reconcile = internalAction({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const rows: Conflict[] = await ctx.runQuery(internal.scheduleWatchConflicts.candidates, {});
    const results = [];
    for (const key of rows) {
      let proof;
      try {
        const [tmdb, maze] = await Promise.all([
          requestTmdb<TmdbListing>("/tv/" + key.tmdbId, { append_to_response: "external_ids,season/" + key.season }),
          requestTvMaze<MazeListing>("/shows/" + key.tvmazeId, { embed: "episodes" }),
        ]);
        proof = confirmFutureWatch(key, tmdb, maze, Date.now());
      } catch {
        results.push({ tmdbId: key.tmdbId, status: "provider-unavailable" });
        continue;
      }
      const status: string = !proof ? "unconfirmed" : args.dryRun !== false ? "verified" :
        await ctx.runMutation(internal.shows.deferFutureWatch, { ...key, ...proof });
      results.push({ tmdbId: key.tmdbId, season: key.season, episode: key.episode, status, releasedBefore: proof?.releasedBefore ?? null });
    }
    return results;
  },
});
