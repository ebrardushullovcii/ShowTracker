import type { SeedRelation, TasteProfile, TasteSeed } from "./taste-profile";

// When the For You page is out of date, and what to do about it once the
// viewer is back in front of it.

/** What a page knew about one of the viewer's titles when it was made. */
export type KnownSeed = { relation: SeedRelation; stage?: TasteSeed["stage"] };

/** What each says about a title, least first. Going back a step is no news. */
const RELATIONS = ["liked", "planned", "watched", "favorite"] as const satisfies readonly SeedRelation[];
const relationRank = (relation: SeedRelation) => RELATIONS.indexOf(relation);
const STAGES = ["planned", "started", "finished"] as const;
const rank = (stage: TasteSeed["stage"]) => (stage ? STAGES.indexOf(stage) + 1 : 0);

/**
 * Whether the viewer has told us something since: added the title, started or
 * finished it, liked it or made it a favorite. One more episode is no news, and
 * neither is taking any of that back.
 */
export function isNewsSince(before: KnownSeed | undefined, seed: KnownSeed) {
  return !before || relationRank(seed.relation) > relationRank(before.relation) || rank(seed.stage) > rank(before.stage);
}

export const knownIn = (profile: TasteProfile): ReadonlyMap<string, KnownSeed> =>
  new Map(profile.seeds.map(({ key, relation, stage }) => [key, { relation, stage }]));

export function newsSince(known: ReadonlyMap<string, KnownSeed>, profile: TasteProfile | undefined): ReadonlySet<string> {
  return new Set((profile?.seeds ?? []).filter((seed) => isNewsSince(known.get(seed.key), seed)).map((seed) => seed.key));
}

export type CatchUp =
  | "nothing"
  /** Swap in the page that was made meanwhile. */
  | "show"
  /** It is there for the asking, and nothing moves until they do. */
  | "offer"
  /** Make one now, in place of what is on screen. */
  | "remake"
  /** Make one out of sight, and then offer it. */
  | "prepare";

export function catchUp({
  from,
  news,
  stale,
  ready,
  atTop,
}: {
  /** "away" was another tab or app. "details" lay over the page, which they never left. "late" is news that arrived just after they were back. */
  from: "away" | "details" | "late";
  /** They told us something the page on screen does not know. */
  news: boolean;
  /** That page is hours old. */
  stale: boolean;
  /** A newer page is waiting, and knows all of it. */
  ready: boolean;
  atTop: boolean;
}): CatchUp {
  // A look at a title is no new visit: without news the page stays, however old.
  if (!news && (from !== "away" || (!stale && !ready))) return "nothing";
  if (from === "late" || !atTop) return ready ? "offer" : "prepare";
  return ready ? "show" : "remake";
}
