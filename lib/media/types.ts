export type ArtKind = "backdrop" | "poster" | "season" | "logo" | "still";

/** One picture of a title. */
export type ArtImage = {
  /** Unique within a gallery: the TMDB file path, or the address of a picture from elsewhere. */
  id: string;
  kind: ArtKind;
  /** TMDB file path, which comes in several sizes. */
  path?: string;
  /** A picture from elsewhere, in the one size it has. */
  url?: string;
  /** Left out when nobody knows. */
  width?: number;
  height?: number;
  aspect: number;
  /** Null when TMDB says there is no lettering on it. */
  language?: string | null;
  /** What it is, for the caption: "Textless Backdrop", "Season 2 Poster". */
  label: string;
  /** Lies on the thumbnail: "Season 2". */
  tag?: string;
};

export type GalleryVideo = {
  /** YouTube video id. */
  key: string;
  name: string;
  type: string;
  official: boolean;
};

export type StillSeason = {
  seasonNumber: number;
  name: string;
  /** How many of its episodes are out. */
  aired: number;
  /** A later one has begun, or it is over. */
  finished: boolean;
};

export type MediaGallery = {
  backdrops: ArtImage[];
  posters: ArtImage[];
  seasons: ArtImage[];
  logos: ArtImage[];
  videos: GalleryVideo[];
  /** Where episode stills come from. Null for a movie, and for a title TMDB does not know. */
  stills: {
    tmdbId: number;
    /** Seasons that have begun airing. */
    seasons: StillSeason[];
    /** The viewer's progress counts in these seasons. A later anime season is tracked as a title of its own. */
    sharesProgress: boolean;
  } | null;
};

/** An episode whose stills could be shown. */
export type SceneEpisode = {
  seasonNumber: number;
  episodeNumber: number;
  name: string;
  rating: number;
  votes: number;
  /** The one still shown on its row in the episode list. */
  stillPath?: string;
};
