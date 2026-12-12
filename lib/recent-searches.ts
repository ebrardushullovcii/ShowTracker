export function withRecentSearch(previous: string[], query: string) {
  const text = query.trim();
  if (!text || previous[0] === text) return previous;
  const key = text.toLowerCase();
  return [text, ...previous.filter((item) => item.toLowerCase() !== key)].slice(0, 5);
}
