/** Zooming into a picture. Places are points from the middle of the screen. Everything here runs on the UI thread. */

export type Zoom = { scale: number; x: number; y: number };
type Point = { x: number; y: number };
type Size = { width: number; height: number };

export const MAX_ZOOM = 3;
export const DOUBLE_TAP_ZOOM = 2.25;
/** From here on it counts as zoomed: a finger moves the picture, not the page. */
export const ZOOMED_FROM = 1.02;

/** How far the picture can be moved until its edge meets the edge of the screen. */
export function panLimits(scale: number, image: Size, screen: Size): Point {
  "worklet";
  return {
    x: Math.max(0, (image.width * scale - screen.width) / 2),
    y: Math.max(0, (image.height * scale - screen.height) / 2),
  };
}

export function clampZoom({ scale, x, y }: Zoom, image: Size, screen: Size): Zoom {
  "worklet";
  const limits = panLimits(scale, image, screen);
  return {
    scale,
    x: Math.min(limits.x, Math.max(-limits.x, x)),
    y: Math.min(limits.y, Math.max(-limits.y, y)),
  };
}

/** Past either end the picture gives way less and less. */
export function softScale(scale: number) {
  "worklet";
  if (scale < 1) return 1 - (1 - scale) * 0.35;
  return scale > MAX_ZOOM ? MAX_ZOOM + (scale - MAX_ZOOM) * 0.2 : scale;
}

/** What was between the fingers as they came down stays between them. */
export function pinchZoom(start: Zoom, from: Point, to: Point, factor: number): Zoom {
  "worklet";
  const scale = softScale(start.scale * factor);
  const grown = scale / start.scale;
  return { scale, x: to.x - (from.x - start.x) * grown, y: to.y - (from.y - start.y) * grown };
}

/** Where a pinch comes to rest. */
export function settleZoom(zoom: Zoom, image: Size, screen: Size): Zoom {
  "worklet";
  const scale = Math.min(MAX_ZOOM, zoom.scale);
  if (scale <= ZOOMED_FROM) return { scale: 1, x: 0, y: 0 };
  const grown = scale / zoom.scale;
  return clampZoom({ scale, x: zoom.x * grown, y: zoom.y * grown }, image, screen);
}

/** A double tap goes in on the place that was tapped, or all the way back out. */
export function toggleZoom(zoom: Zoom, tap: Point, image: Size, screen: Size): Zoom {
  "worklet";
  if (zoom.scale > ZOOMED_FROM) return { scale: 1, x: 0, y: 0 };
  return clampZoom(
    { scale: DOUBLE_TAP_ZOOM, x: tap.x * (1 - DOUBLE_TAP_ZOOM), y: tap.y * (1 - DOUBLE_TAP_ZOOM) },
    image,
    screen
  );
}
