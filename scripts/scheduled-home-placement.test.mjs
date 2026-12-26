import assert from "node:assert/strict";
import test from "node:test";
import { database } from "./convex-test-db.mjs";
import { getHomeWatchingWithOthersFeed } from "../convex/shows.ts";
import { getTodayScheduledWatchlistFeed } from "../convex/schedule.ts";
import { shouldShowActiveWatchlistItem } from "../lib/tracking/home-watchlist-visibility.ts";

for (const projected of [false, true]) {
  test("a shared show off the loaded page stays out of solo Home, projected = " + projected, async t => {
    const date = "2026-12-26", at = Date.parse(date + "T09:25:00Z");
    t.mock.timers.enable({ apis: ["Date"], now: at + 1 });
    const projection = {
      _id: "p", userId: "u", showId: "s", userShowId: "us", title: "Weekly", mediaType: "tv",
      tmdbId: 123, tvmazeId: 456, status: "watching", watchingWithOthers: true,
      lastWatchedAt: at - 86400000, homeSortAt: at - 86400000, watchedEpisodesCount: 1,
      remainingEpisodes: 1, totalEpisodes: 2, updatedAt: at, scheduleProjectionUpdatedAt: 1,
    };
    const slot = { seasonNumber: 1, episodeNumber: 2, airDate: new Date(at).toISOString() };
    const ctx = {
      ...database({
        users: [{ _id: "u" }],
        userShows: [{ _id: "us", userId: "u", showId: "s", watchedEpisodeRanges: "[[1,1,1]]" }],
        feedProjections: [projection, { ...projection, _id: "other", title: "More recent",
          showId: "s2", userShowId: "us2", tmdbId: 999, tvmazeId: 888, homeSortAt: at }],
        userScheduleProjectionWindows: projected ? [{ userId: "u", updatedAt: at, projectionUpdatedAt: at,
          scheduleStartDate: "2026-12-01", scheduleEndDate: "2026-12-31" }] : [],
        userScheduleEvents: projected ? [{ ...slot, date, userId: "u", showId: "s", userShowId: "us",
          feedProjectionId: "p", routeId: "tmdb:tv:123", mediaType: "tv", sourceMediaType: "tv",
          showTitle: "Weekly", airtimeMs: at, sourceMatchesTracked: true, matchConfidence: "direct_id" }] : [],
        scheduleCache: projected ? [] : [{ date, mediaType: "tv", episodes: JSON.stringify([
          { showId: "tvmaze:456", normalizedTitle: "weekly", episode: slot },
        ]) }],
      }),
      auth: { getUserIdentity: async () => ({ subject: "u|session" }) },
    };
    const first = await getHomeWatchingWithOthersFeed._handler(ctx, { limit: 1 });
    assert.deepEqual(first.map(i => i.title), ["More recent"]);
    const today = () => getTodayScheduledWatchlistFeed._handler(ctx, { date, timeZone: "Europe/Belgrade" });
    const counts = { availableCount: 1, futureCount: 0, unavailableCount: 0 };
    const [item] = await today();
    assert.equal(item.title, "Weekly");
    assert.equal(shouldShowActiveWatchlistItem(item, counts, "after_airtime"), false);
    assert.equal(shouldShowActiveWatchlistItem(item, counts, "same_day"), false);
    const all = await getHomeWatchingWithOthersFeed._handler(ctx, { limit: 2 });
    assert.deepEqual(all.map(i => i.title), ["More recent", "Weekly"]);
    ctx.tables.feedProjections[0].watchedEpisodesCount = 0;
    const unstarted = await getHomeWatchingWithOthersFeed._handler(ctx, { limit: 2 });
    assert.deepEqual(unstarted.map(i => i.title), ["More recent"]);
    assert.equal(ctx.tables.feedProjections[0].watchingWithOthers, true);
    ctx.tables.feedProjections[0].watchedEpisodesCount = 1;
    ctx.tables.feedProjections[0].watchingWithOthers = false;
    assert.equal(shouldShowActiveWatchlistItem((await today())[0], counts, "after_airtime"), true);
  });
}
