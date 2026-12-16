export const INACTIVITY_THRESHOLD_DAYS = 30;

// An unwatched backlog can predate the pause by years. Only a recent release
// after the pause and the viewer's last activity can undo an automatic pause.
export function hasReleaseSinceAutoPause(
  viewer: {
    status: string;
    autoPausedAt?: number | null;
    lastWatchedAt?: number | null;
    addedAt?: number;
  },
  airedAt: number | null | undefined,
  now: number
) {
  return viewer.status === "paused" && typeof viewer.autoPausedAt === "number" &&
    typeof airedAt === "number" && airedAt <= now &&
    airedAt > Math.max(viewer.autoPausedAt, viewer.lastWatchedAt ?? viewer.addedAt ?? 0) &&
    now - airedAt < INACTIVITY_THRESHOLD_DAYS * 86_400_000;
}
