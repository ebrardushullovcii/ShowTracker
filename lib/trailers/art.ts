import type { TrailerArt } from "./types";

/** The fields of a TMDB `/images` entry that the picker reads. */
export type TrailerImageSource = {
  file_path?: string | null;
  iso_639_1?: string | null;
  aspect_ratio?: number | null;
  vote_average?: number | null;
};

const IMAGE_BASE = "https://image.tmdb.org/t/p/";
const POSTER_WIDTH = "w780";
const LOGO_WIDTH = "w500";
// Wider than this and the lettering is a thin line at the size a phone has room for.
const MAX_LOGO_ASPECT = 8;

const best = (images: readonly TrailerImageSource[]) =>
  images.reduce<TrailerImageSource | undefined>(
    (top, image) => (!top || (image.vote_average ?? 0) > (top.vote_average ?? 0) ? image : top),
    undefined
  );

/**
 * The artwork a trailer page is built from. Key art without lettering is
 * preferred, because the page sets the title itself; the ordinary poster stands
 * in when there is none. Logos that are not PNG cannot be drawn by the app.
 */
export function pickTrailerArt(
  images: { posters?: readonly TrailerImageSource[]; logos?: readonly TrailerImageSource[] } | null | undefined,
  posterPath?: string | null
): TrailerArt {
  const textless = best((images?.posters ?? []).filter((image) => image.file_path && !image.iso_639_1));
  const logo = best(
    (images?.logos ?? []).filter(
      (image) =>
        image.iso_639_1 === "en" &&
        /\.png$/i.test(image.file_path ?? "") &&
        (image.aspect_ratio ?? 0) > 0 &&
        image.aspect_ratio! <= MAX_LOGO_ASPECT
    )
  );
  const poster = textless?.file_path ?? posterPath;
  return {
    poster: poster ? `${IMAGE_BASE}${POSTER_WIDTH}${poster}` : undefined,
    logo: logo ? { url: `${IMAGE_BASE}${LOGO_WIDTH}${logo.file_path}`, aspect: logo.aspect_ratio! } : undefined,
  };
}
