// TECH_STACK.md "Photo editor": one coordinate system, aspect-fit, the same pan and zoom for photo
// and overlay, touches inverted back to the photo, and positions that survive a different view size.
import { aspectFit } from '../geometry';
import { boxFromDrag, clampTransform, fractionToScreen, initialTransform, MAX_ZOOM, screenToFraction, transformForBox, zoomAround } from '../transform';

const view = { width: 390, height: 600 };
const fit = aspectFit(view.width, view.height, 3024, 4032);

describe('wall view transform', () => {
  it('starts with the whole photo centred', () => {
    const start = initialTransform(fit);
    expect(start).toEqual({ zoom: 1, tx: fit.left, ty: fit.top });
    expect(screenToFraction(fit.left, fit.top, start, fit)).toEqual({ x: 0, y: 0 });
    const corner = screenToFraction(fit.left + fit.width, fit.top + fit.height, start, fit);
    expect(corner.x).toBeCloseTo(1);
    expect(corner.y).toBeCloseTo(1);
  });

  it('maps a photo point to the screen and back at any zoom and pan', () => {
    const point = { x: 0.37, y: 0.81 };
    for (const transform of [initialTransform(fit), { zoom: 3.2, tx: -410, ty: -900 }, { zoom: 7.5, tx: -2000, ty: -3500 }]) {
      const screen = fractionToScreen(point, transform, fit);
      const back = screenToFraction(screen.x, screen.y, transform, fit);
      expect(back.x).toBeCloseTo(point.x, 10);
      expect(back.y).toBeCloseTo(point.y, 10);
    }
  });

  it('keeps the photo point under the fingers fixed while pinching', () => {
    const start = initialTransform(fit);
    const focal = { x: 250, y: 300 };
    const before = screenToFraction(focal.x, focal.y, start, fit);
    const zoomed = zoomAround(start, 2.5, focal.x, focal.y);
    const after = screenToFraction(focal.x, focal.y, zoomed, fit);
    expect(zoomed.zoom).toBe(2.5);
    expect(after.x).toBeCloseTo(before.x, 10);
    expect(after.y).toBeCloseTo(before.y, 10);
  });

  it('limits zoom between the whole photo and MAX_ZOOM', () => {
    const start = initialTransform(fit);
    expect(zoomAround(start, 0.2, 100, 100).zoom).toBe(1);
    expect(zoomAround(start, 100, 100, 100).zoom).toBe(MAX_ZOOM);
  });

  it('keeps a zoomed photo covering the view and a small one centred', () => {
    const panned = clampTransform({ zoom: 3, tx: 500, ty: 500 }, fit, view);
    expect(panned.tx).toBe(0);
    expect(panned.ty).toBe(0);
    const far = clampTransform({ zoom: 3, tx: -99999, ty: -99999 }, fit, view);
    expect(far.tx).toBeCloseTo(view.width - fit.width * 3);
    expect(far.ty).toBeCloseTo(view.height - fit.height * 3);
    const reset = clampTransform({ zoom: 1, tx: 123, ty: -40 }, fit, view);
    const start = initialTransform(fit);
    expect(reset.zoom).toBe(1);
    expect(reset.tx).toBeCloseTo(start.tx);
    expect(reset.ty).toBeCloseTo(start.ty);
  });

  it('frames a box so it fills the view without zooming past the limit', () => {
    const box = { x: 0.4, y: 0.4, width: 0.1, height: 0.1 };
    const framed = transformForBox(box, fit, view, 0, 4);
    expect(framed.zoom).toBe(4);
    const centre = fractionToScreen({ x: 0.45, y: 0.45 }, framed, fit);
    expect(centre.x).toBeCloseTo(view.width / 2);
    expect(centre.y).toBeCloseTo(view.height / 2);
    const whole = transformForBox({ x: 0, y: 0, width: 1, height: 1 }, fit, view);
    expect(whole.zoom).toBe(1);
    expect(whole.tx).toBeCloseTo(fit.left);
    expect(whole.ty).toBeCloseTo(fit.top);
  });

  it('stores positions as fractions, so a saved point lines up again in a different view size', () => {
    // Tap a hold on a small phone, zoomed in...
    const small = aspectFit(320, 480, 3024, 4032);
    const tap = screenToFraction(200, 260, { zoom: 2, tx: -120, ty: -150 }, small);
    // ...and reopen on a larger one, zoomed differently: the same photo point is found again.
    const large = aspectFit(430, 760, 3024, 4032);
    const transform = { zoom: 3.5, tx: -600, ty: -900 };
    const shown = fractionToScreen(tap, transform, large);
    const back = screenToFraction(shown.x, shown.y, transform, large);
    expect(back.x).toBeCloseTo(tap.x, 10);
    expect(back.y).toBeCloseTo(tap.y, 10);
  });

  it('turns a drag into a box on the photo, clipped to its edges, and ignores tiny drags', () => {
    const start = initialTransform(fit);
    const box = boxFromDrag({ x: fit.left - 50, y: fit.top + 10 }, { x: fit.left + fit.width / 2, y: fit.top + fit.height / 2 }, start, fit);
    expect(box?.x).toBe(0);
    expect(box?.y).toBeCloseTo(10 / fit.height);
    expect(box?.width).toBeCloseTo(0.5);
    expect(boxFromDrag({ x: 100, y: 100 }, { x: 104, y: 140 }, start, fit)).toBeNull();
  });
});
