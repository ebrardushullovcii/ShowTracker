import { requestTmdb, moviePerson, type MoviePerson, type TmdbMedia } from "./tmdb";
import { requestAniList, type AniListMedia } from "./anilist";
import { requestTvMaze, type TvMazeShow } from "./tvmaze";
import { normalizeAniListMedia, normalizeTmdbMedia, normalizeTvMazeShow } from "./normalize";
import { castRole, jobRole, parsePersonId, plainBio, type Credit, type Person } from "../people";

type Staff = {
  id: number;
  name: { full: string; native?: string };
  image?: { large?: string };
  languageV2?: string;
  primaryOccupations?: string[];
  description?: string;
  dateOfBirth?: { year?: number };
  homeTown?: string;
};

const staffFields = "id name { full native } image { large } primaryOccupations languageV2";
export type PeoplePage = { items: Person[]; more: boolean };
export type ProfilePage = { person: Person; credits: Credit[]; more: boolean; partial?: boolean };

function animePerson(p: Staff): Person {
  return {
    id: `anilist:staff:${p.id}`,
    name: p.name.full,
    photo: p.image?.large?.includes("/default.") ? undefined : p.image?.large,
    detail: p.primaryOccupations?.slice(0, 2).join(" · ") || "Anime staff",
    known: [p.name.native, p.languageV2].filter(Boolean).join(" · "),
    bio: plainBio(p.description),
    born: [p.dateOfBirth?.year, p.homeTown].filter(Boolean).join(" · "),
  };
}

export type PeopleSource = "TMDB" | "AniList";

async function findPeople(
  source: PeopleSource,
  query: string,
  page: number,
  signal: AbortSignal,
): Promise<PeoplePage> {
  if (source === "TMDB") {
    const result = await requestTmdb<{ results: MoviePerson[]; total_pages: number }>(
      "/search/person",
      { query, page, include_adult: "false" },
      { signal },
    );
    return {
      items: result.results.filter((p) => p.name && p.id && !p.adult).map(moviePerson),
      more: result.total_pages > page,
    };
  }
  const result = await requestAniList<{
    data: { Page: { staff: Staff[]; pageInfo: { hasNextPage: boolean } } };
  }>(
    `query People($query: String!, $page: Int!) {
      Page(page:$page, perPage:20) { pageInfo { hasNextPage } staff(search:$query) { ${staffFields} } }
    }`,
    { query, page },
    { signal },
  );
  const data = result.data.Page;
  return {
    items: data.staff.filter((p) => p?.name?.full && p.id).map(animePerson),
    more: data.pageInfo.hasNextPage,
  };
}

type MovieCredit = TmdbMedia & {
  character?: string;
  job?: string;
  episode_count?: number;
  vote_count?: number;
  popularity?: number;
  adult?: boolean;
  order?: number;
};

async function tmdbProfile(id: number, signal: AbortSignal): Promise<ProfilePage> {
  const person = await requestTmdb<
    MoviePerson & { combined_credits: { cast: MovieCredit[]; crew: MovieCredit[] } }
  >(`/person/${id}`, { append_to_response: "combined_credits" }, { signal });
  if (!person.name || person.adult) throw new Error("Unavailable profile");
  const credits: Credit[] = [];
  for (const item of [...person.combined_credits.cast, ...person.combined_credits.crew]) {
    if (!item.id || item.adult || (item.media_type !== "movie" && item.media_type !== "tv")) continue;
    const character = item.character?.trim() || "";
    const role = item.job ? jobRole(item.job) : castRole(character);
    const label = item.job || character || role;
    const cameo = item.episode_count === 1 || (item.order ?? 0) > 12;
    const appearance = role === "Appearances" || /archive footage/i.test(character);
    credits.push({
      show: normalizeTmdbMedia(item),
      role,
      label: item.episode_count
        ? `${label} · ${item.episode_count} ep${item.episode_count === 1 ? "" : "s"}`
        : label,
      weight: ((item.vote_count || 0) + (item.popularity || 0)) * (appearance ? 0.001 : cameo ? 0.15 : 1),
    });
  }
  const profile = moviePerson(person);
  const jobs = new Set(credits.map((c) => c.role));
  profile.detail = [
    ...new Set([
      profile.detail,
      ...["Directing", "Writing", "Acting", "Voice", "Production"].filter((job) =>
        jobs.has(job as Credit["role"]),
      ),
    ]),
  ]
    .filter(Boolean)
    .slice(0, 3)
    .join(" · ");
  return { person: profile, credits, more: false };
}

type Connection = {
  pageInfo: { hasNextPage: boolean };
  edges: {
    node: (AniListMedia & { popularity?: number; isAdult?: boolean }) | null;
    characters?: { name: { full: string } }[];
    staffRole?: string;
  }[];
};
const media =
  "node { id idMal type isAdult title { english romaji } coverImage { large } startDate { year month day } popularity }";

async function animeProfile(id: number, page: number, signal: AbortSignal): Promise<ProfilePage> {
  const result = await requestAniList<{
    data: { Staff: Staff & { characterMedia: Connection; staffMedia: Connection } };
  }>(
    `query Profile($id: Int!, $page: Int!) {
      Staff(id:$id) {
        ${staffFields} description(asHtml:false) dateOfBirth { year } homeTown
        characterMedia(page:$page, perPage:25, sort:[POPULARITY_DESC,ID]) {
          pageInfo { hasNextPage } edges { characters { name { full } } ${media} }
        }
        staffMedia(type:ANIME, page:$page, perPage:25, sort:[POPULARITY_DESC,ID]) {
          pageInfo { hasNextPage } edges { staffRole ${media} }
        }
      }
    }`,
    { id, page },
    { signal },
  );
  const p = result.data.Staff;
  const credits: Credit[] = [];
  for (const connection of [p.characterMedia, p.staffMedia]) {
    for (const edge of connection.edges) {
      const node = edge?.node;
      if (!node?.id || node.type !== "ANIME" || node.isAdult) continue;
      const voice = connection === p.characterMedia;
      const names = edge.characters
        ?.map((c) => c?.name?.full)
        .filter(Boolean)
        .join(", ");
      const job = edge.staffRole || "Staff";
      credits.push({
        show: normalizeAniListMedia(node),
        weight: node.popularity || 0,
        role: voice ? "Voice" : jobRole(job),
        label: voice ? (names ? `${names} (voice)` : "Voice") : job,
      });
    }
  }
  return {
    person: animePerson(p),
    credits,
    more: p.characterMedia.pageInfo.hasNextPage || p.staffMedia.pageInfo.hasNextPage,
  };
}

type MazeCredit = {
  type?: string;
  voice?: boolean;
  _embedded?: {
    show?: TvMazeShow;
    character?: { name?: string };
    episode?: { _links?: { show?: { name: string; href: string } } };
  };
};

async function mazeProfile(id: number, signal: AbortSignal): Promise<ProfilePage> {
  const path = `/people/${id}`;
  const [p, cast, crew, guest] = await Promise.allSettled([
    requestTvMaze<{ name: string; birthday?: string; image?: { medium?: string } }>(path, {}, signal),
    requestTvMaze<MazeCredit[]>(path + "/castcredits?embed[]=show&embed[]=character", {}, signal),
    requestTvMaze<MazeCredit[]>(path + "/crewcredits?embed=show", {}, signal),
    requestTvMaze<MazeCredit[]>(path + "/guestcastcredits?embed[]=episode&embed[]=character", {}, signal),
  ]);
  if (p.status === "rejected") throw p.reason;
  const credits: Credit[] = [];
  for (const group of [cast, crew, guest]) {
    if (group.status === "rejected") continue;
    for (const item of group.value) {
      const link = item._embedded?.episode?._links?.show;
      const guestId = Number(link?.href?.match(/\/shows\/(\d+)$/)?.[1]);
      const show =
        item._embedded?.show ?? (guestId && link?.name ? { id: guestId, name: link.name } : undefined);
      if (!show?.id) continue;
      const name = item._embedded?.character?.name || "";
      const role = item.type ? jobRole(item.type) : castRole(name, item.voice);
      credits.push({
        show: normalizeTvMazeShow(show),
        weight: 0,
        role,
        label:
          item.type ||
          [item.voice && name ? `${name} (voice)` : name || role, group === guest ? "Guest" : ""]
            .filter(Boolean)
            .join(" · "),
      });
    }
  }
  return {
    person: {
      id: `tvmaze:person:${id}`,
      name: p.value.name,
      photo: p.value.image?.medium,
      born: p.value.birthday?.slice(0, 4),
    },
    credits,
    partial: [cast, crew, guest].some((r) => r.status === "rejected"),
    more: false,
  };
}

// Bound high-cardinality searches and large filmographies separately from the title cache.
const cache = new Map<string, { expires: number; data: ProfilePage | PeoplePage }>();
async function cached<T extends ProfilePage | PeoplePage>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.data as T;
  const data = await load();
  if (!("partial" in data && data.partial)) {
    if (cache.size >= 64) cache.delete(cache.keys().next().value!);
    cache.set(key, { expires: Date.now() + 900_000, data });
  }
  return data;
}

export function searchPeople(source: PeopleSource, query: string, page: number, signal: AbortSignal) {
  return cached(`${source}:${page}:${query}`, () => findPeople(source, query, page, signal));
}

export function getProfile(key: string, page: number, signal: AbortSignal) {
  const parsed = parsePersonId(key);
  if (!parsed) throw new Error("Invalid person");
  const { id, provider } = parsed;
  return cached(`${key}:${page}`, () => {
    if (provider === "tmdb") return tmdbProfile(id, signal);
    if (provider === "tvmaze") return mazeProfile(id, signal);
    return animeProfile(id, page, signal);
  });
}
