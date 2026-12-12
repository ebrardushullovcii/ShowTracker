export function rotate<T>(items: T[], offset: number) {
  if (!items.length) return [];
  const start = offset % items.length;
  return [...items.slice(start), ...items.slice(0, start)];
}

// Surface titles outside the last few batches first. If the pool is exhausted,
// recycle the oldest suggestions first, changing the lead even for a single seed.
export function freshFirst<T>(items: T[], recent: string[][], key: (item: T) => string, turn: number) {
  const lastSeen = new Map<string, number>();
  recent.forEach((batch, i) => batch.forEach((id) => lastSeen.set(id, i + 1)));
  return rotate(items, turn).sort((a, b) => (lastSeen.get(key(a)) ?? 0) - (lastSeen.get(key(b)) ?? 0));
}
