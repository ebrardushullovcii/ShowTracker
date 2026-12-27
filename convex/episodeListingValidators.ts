import { v } from "convex/values";

const episode = {
  id: v.number(),
  season: v.number(),
  episode: v.number(),
  day: v.string(),
  title: v.optional(v.string()),
  runtime: v.optional(v.number()),
};

export const listingWindow = v.object({
  ready: v.boolean(),
  group: v.object({
    tmdbId: v.number(),
    tvmazeId: v.number(),
    imdbId: v.string(),
    source: v.string(),
    previous: v.number(),
    anchor: v.object(episode),
    episodes: v.array(v.object({
      ...episode, availableAt: v.number(), precise: v.boolean(),
      summary: v.optional(v.string()), image: v.optional(v.string()),
    })),
  }),
  phase: v.union(v.literal("waiting"), v.literal("review"), v.literal("matched"), v.literal("withdrawn")),
  targets: v.array(v.object(episode)),
  priorTargets: v.optional(v.array(v.object(episode))),
  trailingTitles: v.optional(v.array(v.string())),
  ambiguous: v.optional(v.boolean()),
  // The new day of a withdrawn listing, when a provider already has one.
  movedTo: v.optional(v.string()),
});

export const listingReceipt = v.object({
  confirmedEarly: v.optional(v.boolean()),
  tvmazeId: v.number(),
  episodeId: v.number(),
  season: v.number(),
  episode: v.number(),
  watchedAt: v.number(),
  day: v.string(),
  label: v.string(),
});

export const listingUpdate = v.union(listingWindow, v.object({
  withdrawal: v.array(v.number()), movedTo: v.optional(v.string()),
}));

// TMDB's own rows after the last season, from a night when TVMaze failed. The
// stored announcement stays, and only the rows next to it are replaced.
export const checklistRows = v.object({
  anchorId: v.number(),
  targets: v.array(v.object(episode)),
  trailingTitles: v.optional(v.array(v.string())),
  // TMDB's later day for a premiere that is no longer on the announced one.
  movedTo: v.optional(v.string()),
});

export const checklistGap = v.object({
  previous: v.number(),
  season: v.number(),
  entries: v.array(v.object({ season: v.number(), episode: v.number(), day: v.string() })),
  // Set when an announced time is known but its listing could not be read.
  until: v.optional(v.number()),
});
