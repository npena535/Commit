// Pan and zoom for the wall view. The photo and its overlay sit in one content box the size of the
// aspect-fit photo, with its origin at the top left. A transform maps content points to the screen:
//   screen = translate + zoom × content
// Every function is a worklet so gestures can run it on the UI thread; tests call them directly.
import { type Box, clamp, type Fit, type Point } from './geometry';

export interface ViewSize {
  width: number;
  height: number;
}

export interface ViewTransform {
  zoom: number;
  tx: number;
  ty: number;
}

/** Deep enough to separate small footholds on a whole-wall photo. */
export const MAX_ZOOM = 8;

export function initialTransform(fit: Fit): ViewTransform {
  'worklet';
  return { zoom: 1, tx: fit.left, ty: fit.top };
}

/** Keep the photo covering the view once it is larger than the view, and centred while it is smaller. */
export function clampTransform(transform: ViewTransform, fit: Fit, view: ViewSize, maxZoom = MAX_ZOOM): ViewTransform {
  'worklet';
  const zoom = clamp(transform.zoom, 1, maxZoom);
  const contentWidth = fit.width * zoom;
  const contentHeight = fit.height * zoom;
  const tx = contentWidth <= view.width ? (view.width - contentWidth) / 2 : clamp(transform.tx, view.width - contentWidth, 0);
  const ty = contentHeight <= view.height ? (view.height - contentHeight) / 2 : clamp(transform.ty, view.height - contentHeight, 0);
  return { zoom, tx, ty };
}

/** Scale by `factor` around a screen point, keeping the part of the photo under it in place. */
export function zoomAround(transform: ViewTransform, factor: number, focalX: number, focalY: number, maxZoom = MAX_ZOOM): ViewTransform {
  'worklet';
  const zoom = clamp(transform.zoom * factor, 1, maxZoom);
  const applied = zoom / transform.zoom;
  return { zoom, tx: focalX - (focalX - transform.tx) * applied, ty: focalY - (focalY - transform.ty) * applied };
}

/** A screen point (in the wall view) as fractions of the photo. Outside the photo gives values outside 0–1. */
export function screenToFraction(x: number, y: number, transform: ViewTransform, fit: Fit): Point {
  'worklet';
  return { x: (x - transform.tx) / transform.zoom / fit.width, y: (y - transform.ty) / transform.zoom / fit.height };
}

export function fractionToScreen(point: Point, transform: ViewTransform, fit: Fit): Point {
  'worklet';
  return { x: transform.tx + point.x * fit.width * transform.zoom, y: transform.ty + point.y * fit.height * transform.zoom };
}

/**
 * The transform that makes a box (fractions of the photo) fill the view, with `pad` (a fraction of the
 * box) around it. Never zooms out past the whole photo; `maxZoom` keeps some context around small boxes.
 */
export function transformForBox(box: Box, fit: Fit, view: ViewSize, pad = 0.15, maxZoom = 4): ViewTransform {
  'worklet';
  const padX = box.width * pad;
  const padY = box.height * pad;
  const x1 = Math.max(0, box.x - padX);
  const y1 = Math.max(0, box.y - padY);
  const x2 = Math.min(1, box.x + box.width + padX);
  const y2 = Math.min(1, box.y + box.height + padY);
  const width = Math.max(1e-3, x2 - x1) * fit.width;
  const height = Math.max(1e-3, y2 - y1) * fit.height;
  const zoom = clamp(Math.min(view.width / width, view.height / height), 1, maxZoom);
  const tx = view.width / 2 - ((x1 + x2) / 2) * fit.width * zoom;
  const ty = view.height / 2 - ((y1 + y2) / 2) * fit.height * zoom;
  return clampTransform({ zoom, tx, ty }, fit, view);
}

/** A box dragged between two screen points, as fractions of the photo and clipped to it. Null if tiny. */
export function boxFromDrag(
  start: Point,
  end: Point,
  transform: ViewTransform,
  fit: Fit,
  minScreenSize = 8,
): Box | null {
  'worklet';
  if (Math.abs(end.x - start.x) < minScreenSize || Math.abs(end.y - start.y) < minScreenSize) return null;
  const a = screenToFraction(start.x, start.y, transform, fit);
  const b = screenToFraction(end.x, end.y, transform, fit);
  const x1 = clamp(Math.min(a.x, b.x), 0, 1);
  const y1 = clamp(Math.min(a.y, b.y), 0, 1);
  const x2 = clamp(Math.max(a.x, b.x), 0, 1);
  const y2 = clamp(Math.max(a.y, b.y), 0, 1);
  if (x2 - x1 <= 0 || y2 - y1 <= 0) return null;
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}
