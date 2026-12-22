import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError, v } from "convex/values";
import { ACCOUNT_SEEN_LIMIT, decodeSeenTrailers, encodeSeenTrailers, mergeSeenTrailers } from "../lib/trailers/seen";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { mutation, query } from "./lib/approvedFunctions";

/** The Liked view shows the newest likes. Older ones stay stored. */
const LIKES_SHOWN = 300;
const YOUTUBE_KEY = /^[A-Za-z0-9_-]{11}$/;
const ARTWORK_HOST = "https://image.tmdb.org/";
/** A full device list, with room to spare. */
const SEEN_TEXT_LIMIT = 4000;

const mediaTypeValidator = v.union(v.literal("tv"), v.literal("movie"));

async function requireUserId(ctx: QueryCtx | MutationCtx) {
  const userId = await getAuthUserId(ctx);
  if (!userId) throw new ConvexError("Sign in to continue.");
  return userId as Id<"users">;
}

function text(value: string | undefined, limit: number) {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, limit) : undefined;
}

// The row is shown back to its owner only, but it is still stored content:
// keep artwork on the image host the app already loads from.
function artwork(value: string | undefined) {
  const url = text(value, 300);
  return url?.startsWith(ARTWORK_HOST) ? url : undefined;
}

export const listLikes = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const likes = await ctx.db
      .query("trailerLikes")
      .withIndex("by_user_likedAt", (q) => q.eq("userId", userId as Id<"users">))
      .order("desc")
      .take(LIKES_SHOWN);
    return likes.map((like) => ({
      mediaType: like.mediaType,
      tmdbId: like.tmdbId,
      videoKey: like.videoKey,
      videoName: like.videoName ?? null,
      title: like.title,
      overview: like.overview ?? null,
      posterUrl: like.posterUrl ?? null,
      backdropUrl: like.backdropUrl ?? null,
      firstAired: like.firstAired ?? null,
      likedAt: like.likedAt,
    }));
  },
});

/** Sets the like rather than flipping it, so a repeated tap cannot undo itself. */
export const setLike = mutation({
  args: {
    mediaType: mediaTypeValidator,
    tmdbId: v.number(),
    liked: v.boolean(),
    videoKey: v.string(),
    videoName: v.optional(v.string()),
    title: v.string(),
    overview: v.optional(v.string()),
    posterUrl: v.optional(v.string()),
    backdropUrl: v.optional(v.string()),
    firstAired: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    if (!Number.isInteger(args.tmdbId) || args.tmdbId <= 0) throw new ConvexError("Unknown title.");

    const existing = await ctx.db
      .query("trailerLikes")
      .withIndex("by_user_title", (q) =>
        q.eq("userId", userId).eq("mediaType", args.mediaType).eq("tmdbId", args.tmdbId)
      )
      .take(5);

    if (!args.liked) {
      for (const like of existing) await ctx.db.delete(like._id);
      return { liked: false };
    }

    const title = text(args.title, 200);
    if (!title || !YOUTUBE_KEY.test(args.videoKey)) throw new ConvexError("That trailer cannot be saved.");

    // Two devices can like the same title at once. Keep a single row.
    for (const duplicate of existing.slice(1)) await ctx.db.delete(duplicate._id);
    const fields = {
      videoKey: args.videoKey,
      videoName: text(args.videoName, 200),
      title,
      overview: text(args.overview, 600),
      posterUrl: artwork(args.posterUrl),
      backdropUrl: artwork(args.backdropUrl),
      firstAired: text(args.firstAired, 20),
    };
    if (existing[0]) {
      // Liking again keeps the original place in the list.
      await ctx.db.patch(existing[0]._id, fields);
    } else {
      await ctx.db.insert("trailerLikes", {
        userId,
        mediaType: args.mediaType,
        tmdbId: args.tmdbId,
        likedAt: Date.now(),
        ...fields,
      });
    }
    return { liked: true };
  },
});

async function seenBy(ctx: QueryCtx, userId: Id<"users">) {
  return await ctx.db.query("trailerMemory").withIndex("by_user", (q) => q.eq("userId", userId)).first();
}

/** The trailers this viewer has watched lately, on any of their devices. Read when they come to the tab, not subscribed to. */
export const getSeen = query({
  args: {},
  returns: v.string(),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    return (userId ? await seenBy(ctx, userId as Id<"users">) : null)?.seen ?? "";
  },
});

/** Adds trailers watched on one device. `seen` is packed like the list itself. */
export const noteSeen = mutation({
  args: { seen: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    if (args.seen.length > SEEN_TEXT_LIMIT) throw new ConvexError("Too many trailers at once.");
    const now = Date.now();
    const memory = await seenBy(ctx, userId);
    const seen = decodeSeenTrailers(memory?.seen, now);
    if (!mergeSeenTrailers(seen, decodeSeenTrailers(args.seen, now)).length) return null;
    const text = encodeSeenTrailers(seen, ACCOUNT_SEEN_LIMIT);
    if (memory) await ctx.db.patch(memory._id, { seen: text });
    else await ctx.db.insert("trailerMemory", { userId, seen: text });
    return null;
  },
});
