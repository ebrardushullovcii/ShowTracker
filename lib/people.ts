import { createShowRouteId } from "./show-route";
import type { NormalizedShow } from "./api/types";

export function parsePersonId(value?: string) {
  if (typeof value !== "string") return null;
  const match = /^(tmdb:person|anilist:staff|tvmaze:person):([1-9]\d*)$/.exec(value ?? "");
  if (!match || !Number.isSafeInteger(Number(match[2]))) return null;
  return { provider: match[1].split(":")[0], id: Number(match[2]) };
}

export type Person = {
  id: string;
  name: string;
  photo?: string;
  detail?: string;
  known?: string;
  bio?: string;
  born?: string;
};

export type Role =
  | "Acting"
  | "Voice"
  | "Directing"
  | "Writing"
  | "Production"
  | "Music"
  | "Appearances"
  | "Other";
export type Credit = {
  show: NormalizedShow;
  role: Role;
  label: string;
  weight: number;
};
export type Work = {
  show: NormalizedShow;
  roles: Map<Role, string[]>;
  weight: number;
  key: string;
};

export function jobRole(job: string): Role {
  if (
    /^(director|series director|chief director|co-director|episode director|direction|directing)(?:$|\s*\()/i.test(
      job,
    )
  )
    return "Directing";
  if (/writer|writing|novel|script|screenplay|story\b|series composition|creator|original work/i.test(job))
    return "Writing";
  if (/producer|production|showrunner/i.test(job)) return "Production";
  if (/music|composer|theme song/i.test(job)) return "Music";
  return "Other";
}

export function castRole(character: string, voice = false): Role {
  if (/^(self|himself|herself|themselves)\b/i.test(character)) return "Appearances";
  return voice || /\((?:uncredited )?voice\)/i.test(character) ? "Voice" : "Acting";
}

export function groupCredits(credits: Credit[]) {
  const works = new Map<string, Work>();
  for (const { show, weight, role, label } of credits) {
    const key = createShowRouteId(show);
    const entry = works.get(key) ?? { show, key, weight, roles: new Map<Role, string[]>() };
    entry.weight = Math.max(weight, entry.weight);
    const labels = entry.roles.get(role) ?? [];
    if (!labels.includes(label)) labels.push(label);
    entry.roles.set(role, labels);
    works.set(key, entry);
  }
  return [...works.values()];
}

export function newestFirst(a: Work, b: Work) {
  return (b.show.firstAired || "").localeCompare(a.show.firstAired || "");
}

export function plainBio(text?: string | null) {
  return text
    ?.replace(/~![\s\S]*?(?:!~|$)/g, "")
    .replace(/^.*\]\(https?:\/\/[^)]*\)\s*$/gm, (line) => (line.length < 160 ? "" : line))
    .replace(/<[^>]*>/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(?:__|\*\*|~~|`)/g, "")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}
