import type { ArtImage } from "./types";

/** Pictures side by side. `columns` is how many a full row has. */
export type ArtRow = { items: ArtImage[]; columns: number };

export function artRows(items: readonly ArtImage[], columns: number): ArtRow[] {
  const rows: ArtRow[] = [];
  for (let at = 0; at < items.length; at += columns) rows.push({ items: items.slice(at, at + columns), columns });
  return rows;
}

/** Backdrops and posters by turns: one and two on a phone, two and four on a desktop. What is left of either follows. */
export function featuredRows(backdrops: readonly ArtImage[], posters: readonly ArtImage[], desktop: boolean): ArtRow[] {
  const wide = artRows(backdrops, desktop ? 2 : 1);
  const tall = artRows(posters, desktop ? 4 : 2);
  const rows: ArtRow[] = [];
  for (let at = 0; at < Math.max(wide.length, tall.length); at += 1) {
    if (wide[at]) rows.push(wide[at]);
    if (tall[at]) rows.push(tall[at]);
  }
  return rows;
}

/** Posters all get the same shape in the grid, so the rows line up. The viewer shows them whole. */
export const gridAspect = (item: ArtImage) =>
  item.kind === "poster" || item.kind === "season" ? 2 / 3 : item.kind === "logo" ? 16 / 9 : item.aspect;

/** Shares the width out by shape, so every picture in the row is equally tall. A row that is not full keeps its places empty. */
export function justifyRow(aspects: readonly number[], columns: number, width: number, gap: number) {
  if (!aspects.length) return { height: 0, widths: [] };
  const sum = aspects.reduce((total, aspect) => total + aspect, 0);
  const missing = Math.max(0, columns - aspects.length) * (sum / aspects.length);
  const height = Math.max(0, width - gap * (Math.max(columns, aspects.length) - 1)) / (sum + missing);
  return { height, widths: aspects.map((aspect) => aspect * height) };
}

/** The largest size at which the whole picture fits. */
export function fitInside(aspect: number, width: number, height: number) {
  return width / height > aspect ? { width: height * aspect, height } : { width, height: width / aspect };
}
