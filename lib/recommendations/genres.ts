// One genre vocabulary across TMDB TV, TMDB movies and AniList, so taste
// learned from shows can rank movies and the other way round.
const TMDB_GENRES: Record<number, string> = {
  10759: "action_adventure",
  28: "action_adventure",
  12: "action_adventure",
  16: "animation",
  35: "comedy",
  80: "crime",
  99: "documentary",
  18: "drama",
  10751: "family",
  10762: "kids",
  9648: "mystery",
  10763: "news",
  10764: "reality",
  10765: "scifi_fantasy",
  14: "scifi_fantasy",
  878: "scifi_fantasy",
  10766: "soap",
  10767: "talk",
  10768: "war_politics",
  10752: "war_politics",
  36: "history",
  27: "horror",
  10402: "music",
  10749: "romance",
  53: "thriller",
  37: "western",
};

const ANILIST_GENRES: Record<string, string> = {
  action: "action_adventure",
  adventure: "action_adventure",
  comedy: "comedy",
  drama: "drama",
  fantasy: "scifi_fantasy",
  "sci-fi": "scifi_fantasy",
  supernatural: "scifi_fantasy",
  mecha: "scifi_fantasy",
  "mahou shoujo": "scifi_fantasy",
  mystery: "mystery",
  psychological: "thriller",
  thriller: "thriller",
  horror: "horror",
  romance: "romance",
  "slice of life": "slice_of_life",
  sports: "sports",
  music: "music",
};

// TV has no thriller genre and movies rarely carry crime or mystery alone.
const RELATED: Record<string, string[]> = {
  thriller: ["crime", "mystery"],
  crime: ["thriller"],
  mystery: ["thriller"],
};

export const ANIMATION = "animation";

export function tmdbGenreKeys(ids: readonly number[] | undefined) {
  const keys = new Set<string>();
  for (const id of ids ?? []) {
    const key = TMDB_GENRES[id];
    if (key) keys.add(key);
  }
  return [...keys];
}

// Anime as viewers mean it: Japanese animation. Western cartoons and
// animation from elsewhere stay with TV.
export function isJapaneseAnimation(title: { genreIds?: readonly number[]; originalLanguage?: string; originCountry?: readonly string[] }) {
  if (!title.genreIds?.includes(16)) return false;
  return title.originalLanguage ? title.originalLanguage === "ja" : Boolean(title.originCountry?.includes("JP"));
}

export function anilistGenreKeys(names: readonly string[] | undefined) {
  // Everything AniList lists is animation, whatever else it is.
  const keys = new Set<string>([ANIMATION]);
  for (const name of names ?? []) {
    const key = ANILIST_GENRES[name.trim().toLowerCase()];
    if (key) keys.add(key);
  }
  return [...keys];
}

export type GenreAffinity = Map<string, number>;

// Share of the taste weight carried by each genre, 0..1.
export function genreShare(affinity: GenreAffinity, total: number, genre: string) {
  if (total <= 0) return 0;
  const own = (affinity.get(genre) ?? 0) / total;
  let related = 0;
  for (const other of RELATED[genre] ?? []) {
    related = Math.max(related, (affinity.get(other) ?? 0) / total);
  }
  return Math.max(own, related * 0.6);
}

// How well a title's genres sit inside the viewer's taste, 0..1. A title is
// judged mostly by its best-loved genre so one odd tag does not sink it.
export function genreFit(affinity: GenreAffinity, total: number, genres: readonly string[]) {
  if (total <= 0 || genres.length === 0) return 0.5;
  const shares = [...affinity.keys()]
    .map((genre) => genreShare(affinity, total, genre))
    .sort((a, b) => b - a);
  const reference = shares.slice(0, 3).reduce((sum, share) => sum + share, 0) / Math.min(3, shares.length || 1);
  if (reference <= 0) return 0.5;
  let best = 0;
  let sum = 0;
  for (const genre of genres) {
    const share = genreShare(affinity, total, genre);
    best = Math.max(best, share);
    sum += share;
  }
  return Math.min(1, (0.6 * best + 0.4 * (sum / genres.length)) / reference);
}
