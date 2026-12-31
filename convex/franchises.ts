import { getAuthUserId } from "@convex-dev/auth/server";
import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation } from "./_generated/server";
import type { QueryCtx } from "./_generated/server";
import { franchiseItem, franchiseLinkFields, franchiseMediaType, franchiseRelation } from "./franchiseValidators";
import { query } from "./lib/approvedFunctions";

/** Titles of one library looked up. Each costs one small index read. */
const MAX_LIBRARY = 1500;
const MAX_FAVORITES = 100;
/** More than anyone gets through; keeps the answer small for a very large library. */
const MAX_MATCHES = 200;
const PRUNE_PAGE = 100;

/** Most direct first. Settles which parent speaks for a title when two are equally loved. */
const DIRECTNESS: Record<Infer<typeof franchiseRelation>, number> = {
  more_seasons: 9,
  revival: 8,
  sequel: 7,
  continuation_movie: 6,
  special_movie: 5,
  spinoff: 4,
  prequel: 3,
  related_movie: 2,
  original: 1,
  remake: 0,
};

const linksOf = (ctx: QueryCtx, sourceKey: string) =>
  ctx.db.query("franchiseLinks").withIndex("by_sourceKey", (q) => q.eq("sourceKey", sourceKey)).first();

// Anime tracked through AniList is a series on TMDB, unless it is a film there.
function titleKey(title: Pick<Doc<"shows">, "mediaType" | "tmdbId" | "anilistFormat">) {
  if (typeof title.tmdbId !== "number") return null;
  const movie = title.mediaType === "movie" || (title.mediaType === "anime" && title.anilistFormat === "MOVIE");
  return `${movie ? "movie" : "tv"}:${title.tmdbId}`;
}

/** The verified franchise titles that go with one title, for its Details page. */
export const getRelatedForTitle = query({
  args: { mediaType: franchiseMediaType, tmdbId: v.number() },
  returns: v.object({ items: v.array(franchiseItem) }),
  handler: async (ctx, { mediaType, tmdbId }) => {
    const row = await linksOf(ctx, `${mediaType}:${tmdbId}`);
    return { items: row?.items ?? [] };
  },
});

/**
 * Franchise titles that follow from what the viewer watches or loves and that
 * are not in their library yet, strongest parent first. Nothing follows from a
 * dropped title. Read once when a page is built, not subscribed to.
 */
export const getRelatedForViewer = query({
  args: {},
  returns: v.array(v.object({ sourceKey: v.string(), sourceTitle: v.string(), item: franchiseItem })),
  handler: async (ctx) => {
    const authId = await getAuthUserId(ctx);
    if (!authId) return [];
    const userId = authId as Id<"users">;
    // The projections carry each tracked row's status next to the title's ids,
    // which saves loading every show document of the library.
    const [library, favorites] = await Promise.all([
      ctx.db.query("feedProjections").withIndex("by_user", (q) => q.eq("userId", userId)).take(MAX_LIBRARY),
      ctx.db.query("userFavorites").withIndex("by_user", (q) => q.eq("userId", userId)).order("desc").take(MAX_FAVORITES),
    ]);

    const owned = new Set<string>();
    const dropped = new Set<string>();
    const parents = new Map<string, number>();
    const parent = (key: string, strength: number) => parents.set(key, Math.max(parents.get(key) ?? 0, strength));
    const listed = new Set<string>();
    for (const row of library) {
      listed.add(row.showId);
      const key = titleKey(row);
      if (!key) continue;
      owned.add(key);
      if (row.status === "dropped") dropped.add(key);
      else if (row.status !== "plan_to_watch") {
        parent(key, (row.status === "paused" ? 0.5 : 1) + Math.log10(1 + Math.max(0, row.watchedEpisodesCount)));
      }
    }

    await Promise.all(
      favorites.map(async ({ showId }) => {
        const [show, tracked] = await Promise.all([
          ctx.db.get(showId),
          // Only a library past the limit above has favorites that were not read with it.
          listed.has(showId)
            ? null
            : ctx.db.query("userShows").withIndex("by_user_show", (q) => q.eq("userId", userId).eq("showId", showId)).first(),
        ]);
        const key = show && titleKey(show);
        if (!key) return;
        if (tracked) owned.add(key);
        if (tracked?.status === "dropped") dropped.add(key);
        parent(key, 10 + (parents.get(key) ?? 0));
      })
    );
    // The same title can be tracked twice, as anime and as TV. Dropped in either is dropped.
    for (const key of dropped) parents.delete(key);

    const rows = await Promise.all([...parents.keys()].map((key) => linksOf(ctx, key)));
    const best = new Map<string, { sourceKey: string; sourceTitle: string; item: Infer<typeof franchiseItem>; strength: number }>();
    for (const row of rows) {
      if (!row) continue;
      const strength = parents.get(row.sourceKey) ?? 0;
      for (const item of row.items) {
        const key = `${item.mediaType}:${item.tmdbId}`;
        if (owned.has(key)) continue;
        const other = best.get(key);
        const stronger =
          !other ||
          strength > other.strength ||
          (strength === other.strength && DIRECTNESS[item.relation] > DIRECTNESS[other.item.relation]);
        if (stronger) best.set(key, { sourceKey: row.sourceKey, sourceTitle: row.sourceTitle, item, strength });
      }
    }
    return [...best.values()]
      .sort((a, b) => b.strength - a.strength || DIRECTNESS[b.item.relation] - DIRECTNESS[a.item.relation])
      .slice(0, MAX_MATCHES)
      .map(({ sourceKey, sourceTitle, item }) => ({ sourceKey, sourceTitle, item }));
  },
});

export const upsertBatch = internalMutation({
  args: { rows: v.array(v.object(franchiseLinkFields)), updatedAt: v.number() },
  returns: v.object({ inserted: v.number(), updated: v.number() }),
  handler: async (ctx, { rows, updatedAt }) => {
    let inserted = 0;
    let updated = 0;
    // One after another, so a source that is in the batch twice stays one row.
    for (const row of rows) {
      const existing = await linksOf(ctx, row.sourceKey);
      if (existing) {
        await ctx.db.patch(existing._id, { ...row, updatedAt });
        updated += 1;
      } else {
        await ctx.db.insert("franchiseLinks", { ...row, updatedAt });
        inserted += 1;
      }
    }
    return { inserted, updated };
  },
});

/** Removes what the latest run no longer lists, a page at a time. Leave `cursor` out: it carries on by itself. */
export const pruneOlderThan = internalMutation({
  args: { cutoff: v.number(), cursor: v.optional(v.string()) },
  returns: v.object({ deleted: v.number(), done: v.boolean() }),
  handler: async (ctx, { cutoff, cursor }): Promise<{ deleted: number; done: boolean }> => {
    const { page, isDone, continueCursor } = await ctx.db
      .query("franchiseLinks")
      .paginate({ cursor: cursor ?? null, numItems: PRUNE_PAGE });
    const stale = page.filter((row) => row.updatedAt < cutoff);
    for (const row of stale) await ctx.db.delete(row._id);
    if (!isDone) await ctx.scheduler.runAfter(0, internal.franchises.pruneOlderThan, { cutoff, cursor: continueCursor });
    return { deleted: stale.length, done: isDone };
  },
});
