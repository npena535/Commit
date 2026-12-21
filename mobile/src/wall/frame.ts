// Framing the problem before analysis: a box (fractions of the photo) the climber drags by its corners
// or moves whole. Analysing only that part finds smaller holds and skips floor, mats and ceiling.
import { type Box, clamp } from './geometry';

export type Corner = 'tl' | 'tr' | 'bl' | 'br';

/** Smallest frame side, as a fraction of the photo. */
export const MIN_FRAME = 0.08;

/** A frame from two opposite corners, clamped to the photo and at least MIN_FRAME on each side. */
export function frameFromCorners(x1: number, y1: number, x2: number, y2: number): Box {
  const left = clamp(Math.min(x1, x2), 0, 1 - MIN_FRAME);
  const top = clamp(Math.min(y1, y2), 0, 1 - MIN_FRAME);
  const right = clamp(Math.max(x1, x2), left + MIN_FRAME, 1);
  const bottom = clamp(Math.max(y1, y2), top + MIN_FRAME, 1);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Move one corner to a point, keeping the opposite corner where it is. */
export function moveCorner(frame: Box, corner: Corner, x: number, y: number): Box {
  const right = frame.x + frame.width;
  const bottom = frame.y + frame.height;
  switch (corner) {
    case 'tl':
      return frameFromCorners(Math.min(x, right - MIN_FRAME), Math.min(y, bottom - MIN_FRAME), right, bottom);
    case 'tr':
      return frameFromCorners(frame.x, Math.min(y, bottom - MIN_FRAME), Math.max(x, frame.x + MIN_FRAME), bottom);
    case 'bl':
      return frameFromCorners(Math.min(x, right - MIN_FRAME), frame.y, right, Math.max(y, frame.y + MIN_FRAME));
    case 'br':
      return frameFromCorners(frame.x, frame.y, Math.max(x, frame.x + MIN_FRAME), Math.max(y, frame.y + MIN_FRAME));
  }
}

/** Move the whole frame, keeping its size and keeping it on the photo. */
export function moveFrame(frame: Box, dx: number, dy: number): Box {
  return { ...frame, x: clamp(frame.x + dx, 0, 1 - frame.width), y: clamp(frame.y + dy, 0, 1 - frame.height) };
}

/** The corner within `reach` (same units as the points) of a point, nearest first. */
export function cornerNear(frame: Box, x: number, y: number, reachX: number, reachY: number): Corner | null {
  const corners: [Corner, number, number][] = [
    ['tl', frame.x, frame.y],
    ['tr', frame.x + frame.width, frame.y],
    ['bl', frame.x, frame.y + frame.height],
    ['br', frame.x + frame.width, frame.y + frame.height],
  ];
  let best: Corner | null = null;
  let bestDistance = Infinity;
  for (const [corner, cx, cy] of corners) {
    const dx = (x - cx) / reachX;
    const dy = (y - cy) / reachY;
    const distance = Math.hypot(dx, dy);
    if (distance <= 1 && distance < bestDistance) {
      best = corner;
      bestDistance = distance;
    }
  }
  return best;
}

export function insideFrame(frame: Box, x: number, y: number): boolean {
  return x >= frame.x && x <= frame.x + frame.width && y >= frame.y && y <= frame.y + frame.height;
}
