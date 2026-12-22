import type { TrailerArt } from "./types";

/** The fields of a TMDB `/images` entry that the picker reads. */
export type TrailerImageSource = {
  file_path?: string | null;
  iso_639_1?: string | null;
  aspect_ratio?: number | null;
  width?: number | null;
  vote_average?: number | null;
};

const IMAGE_BASE = "https://image.tmdb.org/t/p/";
const POSTER_WIDTH = "w780";
const LOGO_WIDTH = "w500";
/** A wide still is cropped to a tall page, so it needs all the height it has, within reason. */
const LARGEST_ORIGINAL = 1920;
// Wider than this and the lettering is a thin line at the size a phone has room for.
const MAX_LOGO_ASPECT = 8;

const best = (images: readonly TrailerImageSource[]) =>
  images.reduce<TrailerImageSource | undefined>(
    (top, image) => (!top || (image.vote_average ?? 0) > (top.vote_average ?? 0) ? image : top),
    undefined
  );

const textless = (images: readonly TrailerImageSource[] | undefined) =>
  best((images ?? []).filter((image) => image.file_path && !image.iso_639_1));

/**
 * The artwork a trailer page is built from. The page sets the title itself, in
 * the title's own logo, so the art behind it should carry no lettering: a
 * textless poster, or else a textless still cropped tall. The ordinary poster
 * is the last resort, and then the logo stays off: the poster already has it.
 * Logos that are not PNG cannot be drawn by the app.
 */
export function pickTrailerArt(
  images:
    | {
        posters?: readonly TrailerImageSource[];
        backdrops?: readonly TrailerImageSource[];
        logos?: readonly TrailerImageSource[];
      }
    | null
    | undefined,
  posterPath?: string | null
): TrailerArt {
  const poster = textless(images?.posters);
  const still = poster ? undefined : textless(images?.backdrops);
  if (!poster && !still) return { poster: posterPath ? `${IMAGE_BASE}${POSTER_WIDTH}${posterPath}` : undefined };

  const stillWidth = still && (still.width ?? Infinity) <= LARGEST_ORIGINAL ? "original" : "w1280";
  const logo = best(
    (images?.logos ?? []).filter(
      (image) =>
        image.iso_639_1 === "en" &&
        /\.png$/i.test(image.file_path ?? "") &&
        (image.aspect_ratio ?? 0) > 0 &&
        image.aspect_ratio! <= MAX_LOGO_ASPECT
    )
  );
  return {
    poster: poster ? `${IMAGE_BASE}${POSTER_WIDTH}${poster.file_path}` : `${IMAGE_BASE}${stillWidth}${still!.file_path}`,
    logo: logo ? { url: `${IMAGE_BASE}${LOGO_WIDTH}${logo.file_path}`, aspect: logo.aspect_ratio! } : undefined,
  };
}
