import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError, v } from "convex/values";
import { decodePassed, encodePassed, notePassed as withPassed } from "../lib/recommendations/passed";
import type { Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { mutation, query } from "./lib/approvedFunctions";

/** About what a long scroll shows between two saves. */
const MAX_KEYS = 200;

async function memoryOf(ctx: QueryCtx, userId: Id<"users">) {
  return await ctx.db.query("suggestionMemory").withIndex("by_user", (q) => q.eq("userId", userId)).first();
}

/**
 * What the viewer has scrolled past in For You, on any of their devices, and
 * when they were last there. Read once when a page is built, not subscribed to.
 */
export const getPassed = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    const memory = userId ? await memoryOf(ctx, userId as Id<"users">) : null;
    return { passed: memory?.passed ?? "", at: memory?.updatedAt ?? null };
  },
});

export const notePassed = mutation({
  args: { keys: v.array(v.string()), opened: v.optional(v.array(v.string())) },
  returns: v.null(),
  handler: async (ctx, { keys, opened = [] }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Sign in to continue.");
    if (keys.length + opened.length === 0) return null;
    if (keys.length > MAX_KEYS || opened.length > MAX_KEYS) throw new ConvexError("Too many titles at once.");
    const now = Date.now();
    const memory = await memoryOf(ctx, userId as Id<"users">);
    const passed = encodePassed(withPassed(decodePassed(memory?.passed), keys, now, opened), now);
    if (memory) await ctx.db.patch(memory._id, { passed, updatedAt: now });
    else await ctx.db.insert("suggestionMemory", { userId: userId as Id<"users">, passed, updatedAt: now });
    return null;
  },
});
