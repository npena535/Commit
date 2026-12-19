// Pure geometry helpers. Everything stored is a fraction of the upright original image;
// these convert to image pixels for drawing and hit testing. Port 1:1 to TypeScript later.

/** Outline of a hold in image pixels: its polygon if known, otherwise its box corners. */
export function holdOutline(hold, width, height) {
  if (hold.polygon && hold.polygon.length >= 3) {
    return hold.polygon.map(([x, y]) => [x * width, y * height]);
  }
  const { x, y, width: w, height: h } = hold.bbox;
  return [
    [x * width, y * height],
    [(x + w) * width, y * height],
    [(x + w) * width, (y + h) * height],
    [x * width, (y + h) * height],
  ];
}

export function pointsAttribute(points) {
  return points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
}

export function pointInPolygon([px, py], polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Distance from a pixel point to a hold's box in pixels (0 inside). */
export function distanceToBox([px, py], bbox, width, height) {
  const x1 = bbox.x * width;
  const y1 = bbox.y * height;
  const x2 = x1 + bbox.width * width;
  const y2 = y1 + bbox.height * height;
  const dx = Math.max(x1 - px, 0, px - x2);
  const dy = Math.max(y1 - py, 0, py - y2);
  return Math.hypot(dx, dy);
}

/**
 * Pick the hold under a pixel point. Inside an outline wins (smallest first, so a hold on a
 * volume beats the volume); otherwise the nearest box within `tolerance` pixels.
 */
export function hitTest(point, holds, width, height, tolerance) {
  const inside = holds
    .filter((hold) => pointInPolygon(point, holdOutline(hold, width, height)))
    .sort((a, b) => a.area - b.area);
  if (inside.length) return inside[0];
  let best = null;
  let bestDistance = tolerance;
  for (const hold of holds) {
    const distance = distanceToBox(point, hold.bbox, width, height);
    if (distance <= bestDistance) {
      best = hold;
      bestDistance = distance;
    }
  }
  return best;
}

/** Spoken location such as "upper left" for the accessible hold list. */
export function positionLabel(center) {
  const vertical = center.y < 1 / 3 ? "upper" : center.y > 2 / 3 ? "lower" : "middle";
  const horizontal = center.x < 1 / 3 ? "left" : center.x > 2 / 3 ? "right" : "centre";
  return `${vertical} ${horizontal}`;
}

/** Union of normalized boxes, padded, clamped to the image. */
export function unionBox(boxes, pad = 0.04) {
  if (!boxes.length) return { x: 0, y: 0, width: 1, height: 1 };
  const x1 = Math.max(0, Math.min(...boxes.map((b) => b.x)) - pad);
  const y1 = Math.max(0, Math.min(...boxes.map((b) => b.y)) - pad);
  const x2 = Math.min(1, Math.max(...boxes.map((b) => b.x + b.width)) + pad);
  const y2 = Math.min(1, Math.max(...boxes.map((b) => b.y + b.height)) + pad);
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

/** Aspect-fit an image into a view: scale = min(viewW / imageW, viewH / imageH), centred. */
export function aspectFit(viewWidth, viewHeight, imageWidth, imageHeight) {
  const scale = Math.min(viewWidth / imageWidth, viewHeight / imageHeight);
  const width = imageWidth * scale;
  const height = imageHeight * scale;
  return { scale, width, height, left: (viewWidth - width) / 2, top: (viewHeight - height) / 2 };
}

export function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}
