import type { ForYouItem } from "./session";

export function spotlight(recommendations: ForYouItem[]) {
  const heroItem = recommendations.slice(0, 5).find((item) => item.show.backdropUrl);
  const gridItems = heroItem ? recommendations.filter((item) => item.key !== heroItem.key) : recommendations;
  return { heroItem, gridItems };
}
