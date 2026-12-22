// What the viewer has scrolled past in For You without adding it.
//
// Passing a title over is no dislike: they may well add it another day. So it
// steps back for a while and lets something new have its place, a little longer
// each time it is passed over again, and then it is as good as before. It says
// nothing about titles that resemble it.

export type Passed = {
  /** Visits on which it was on screen. */
  times: number;
  /** The last of them, in quarter days since 1970. */
  at: number;
};

/** After the first, second and any later pass: how much of its score a title keeps, and the days until it has all of it back. */
const REST = [
  { keeps: 0.6, days: 5 },
  { keeps: 0.45, days: 14 },
  { keeps: 0.35, days: 30 },
];

/** The newest are kept. The text for this many is about 6 KB. */
export const PASSED_LIMIT = 900;
/** Long rested. Forgotten, so that it starts over. */
const FORGET_DAYS = 90;
const MAX_TIMES = 9;
/** Coming back several times in an afternoon is one visit, not several. */
const VISIT_MS = 6 * 60 * 60 * 1000;
const VISITS_PER_DAY = 4;

const PREFIXES = [
  ["t", "tmdb:tv:"],
  ["m", "tmdb:movie:"],
  ["a", "anilist:anime:"],
  ["j", "jikan:anime:"],
] as const;

export const visitOf = (timeMs: number) => Math.floor(timeMs / VISIT_MS);

/** Titles that are still resting, and how much of its score each keeps today (0..1). */
export function restingTitles(passed: ReadonlyMap<string, Passed>, now: number) {
  const resting = new Map<string, number>();
  for (const [key, { times, at }] of passed) {
    const { keeps, days } = REST[Math.min(times, REST.length) - 1];
    const rested = Math.max(0, visitOf(now) - at) / VISITS_PER_DAY / days;
    if (rested < 1) resting.set(key, keeps + (1 - keeps) * rested);
  }
  return resting;
}

/** `opened` are titles the viewer wanted to know more about. Those were not passed over. */
export function notePassed(passed: ReadonlyMap<string, Passed>, keys: readonly string[], now: number, opened: readonly string[] = []) {
  const next = new Map(passed);
  const at = visitOf(now);
  for (const key of keys) {
    const before = next.get(key);
    if (before?.at !== at) next.set(key, { times: Math.min(MAX_TIMES, (before?.times ?? 0) + 1), at });
  }
  for (const key of opened) next.delete(key);
  return next;
}

/** Ids are grouped by visit and number of passes, which is most of what they share. */
export function encodePassed(passed: ReadonlyMap<string, Passed>, now: number) {
  const groups = new Map<string, string[]>();
  const newest = [...passed]
    .filter(([, { at }]) => visitOf(now) - at <= FORGET_DAYS * VISITS_PER_DAY)
    .sort((a, b) => b[1].at - a[1].at);
  let kept = 0;
  for (const [key, { times, at }] of newest) {
    if (kept >= PASSED_LIMIT) break;
    const prefix = PREFIXES.find(([, start]) => key.startsWith(start));
    const id = Number(prefix && key.slice(prefix[1].length));
    if (!prefix || !Number.isSafeInteger(id) || id <= 0) continue;
    const group = `${at.toString(36)}.${times}`;
    groups.set(group, [...(groups.get(group) ?? []), prefix[0] + id.toString(36)]);
    kept += 1;
  }
  return [...groups].map(([group, ids]) => `${group}:${ids.join(",")}`).join(";");
}

export function decodePassed(text: string | null | undefined) {
  const passed = new Map<string, Passed>();
  for (const part of (text ?? "").split(";")) {
    const match = /^([0-9a-z]{1,5})\.([1-9]):([0-9a-z,]+)$/.exec(part);
    if (!match) continue;
    for (const entry of match[3].split(",")) {
      const prefix = PREFIXES.find(([short]) => short === entry[0]);
      const id = Number.parseInt(entry.slice(1), 36);
      if (prefix && Number.isSafeInteger(id) && id > 0) {
        passed.set(prefix[1] + id, { times: Number(match[2]), at: Number.parseInt(match[1], 36) });
      }
    }
  }
  return passed;
}
