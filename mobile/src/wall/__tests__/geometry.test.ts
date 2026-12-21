import { aspectFit, crowdedAt, distanceToBox, hitTest, holdOutline, isWholePhoto, type OutlineHold, pointInPolygon, positionLabel, unionBox } from '../geometry';

const hold = (id: string, x: number, y: number, size: number, extra: Partial<OutlineHold> = {}): OutlineHold => ({
  id,
  bbox: { x, y, width: size, height: size },
  center: { x: x + size / 2, y: y + size / 2 },
  area: size * size,
  is_volume: false,
  ...extra,
});

describe('geometry', () => {
  it('outlines a hold by its polygon, or its box corners when there is none', () => {
    const corners = holdOutline(hold('a', 0.1, 0.2, 0.1), 100, 200);
    [
      [10, 40],
      [20, 40],
      [20, 60],
      [10, 60],
    ].forEach(([x, y], index) => {
      expect(corners[index][0]).toBeCloseTo(x);
      expect(corners[index][1]).toBeCloseTo(y);
    });
    const triangle = hold('b', 0, 0, 1, { polygon: [[0, 0], [1, 0], [0, 1]] });
    expect(holdOutline(triangle, 10, 10)).toEqual([
      [0, 0],
      [10, 0],
      [0, 10],
    ]);
  });

  it('tests points against polygons and boxes', () => {
    const square: [number, number][] = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ];
    expect(pointInPolygon([5, 5], square)).toBe(true);
    expect(pointInPolygon([15, 5], square)).toBe(false);
    expect(distanceToBox([5, 5], { x: 0, y: 0, width: 0.1, height: 0.1 }, 100, 100)).toBe(0);
    expect(distanceToBox([13, 14], { x: 0, y: 0, width: 0.1, height: 0.1 }, 100, 100)).toBe(5);
  });

  it('prefers the smallest outline under the point, so a hold on a volume beats the volume', () => {
    const volume = hold('volume', 0, 0, 0.5, { is_volume: true });
    const onVolume = hold('small', 0.1, 0.1, 0.05);
    expect(hitTest([12, 12], [volume, onVolume], 100, 100, 5)?.id).toBe('small');
    expect(hitTest([30, 30], [volume, onVolume], 100, 100, 5)?.id).toBe('volume');
  });

  it('falls back to the nearest box within the tolerance, and nothing beyond it', () => {
    const near = hold('near', 0.5, 0.5, 0.05);
    expect(hitTest([48, 52], [near], 100, 100, 3)?.id).toBe('near');
    expect(hitTest([40, 52], [near], 100, 100, 3)).toBeNull();
  });

  it('names positions in thirds for VoiceOver', () => {
    expect(positionLabel({ x: 0.1, y: 0.1 })).toBe('upper left');
    expect(positionLabel({ x: 0.5, y: 0.5 })).toBe('middle centre');
    expect(positionLabel({ x: 0.9, y: 0.9 })).toBe('lower right');
  });

  it('pads and clamps a union of boxes to the photo', () => {
    expect(unionBox([])).toEqual({ x: 0, y: 0, width: 1, height: 1 });
    const box = unionBox([
      { x: 0.02, y: 0.5, width: 0.1, height: 0.1 },
      { x: 0.5, y: 0.9, width: 0.1, height: 0.08 },
    ]);
    expect(box.x).toBe(0);
    expect(box.y).toBeCloseTo(0.46);
    expect(box.x + box.width).toBeCloseTo(0.64);
    expect(box.y + box.height).toBe(1);
  });

  it('aspect-fits and centres an image', () => {
    const tall = aspectFit(400, 800, 3000, 4000);
    expect(tall.scale).toBeCloseTo(400 / 3000);
    expect(tall.width).toBeCloseTo(400);
    expect(tall.height).toBeCloseTo(533.333);
    expect(tall.left).toBeCloseTo(0);
    expect(tall.top).toBeCloseTo((800 - 533.333) / 2);
    const wide = aspectFit(400, 800, 4000, 1000);
    expect(wide.width).toBe(400);
    expect(wide.height).toBe(100);
    expect(wide.top).toBe(350);
  });

  it('treats a missing or nearly full region as the whole photo', () => {
    expect(isWholePhoto(null)).toBe(true);
    expect(isWholePhoto({ x: 0, y: 0, width: 0.995, height: 1 })).toBe(true);
    expect(isWholePhoto({ x: 0.1, y: 0, width: 0.8, height: 1 })).toBe(false);
  });
});

describe('crowdedAt', () => {
  const box = (id: string, x: number, y: number) => ({ id, bbox: { x, y, width: 0.02, height: 0.02 }, center: { x: x + 0.01, y: y + 0.01 }, area: 4, is_volume: false });
  const holds = [box('a', 0.1, 0.1), box('b', 0.13, 0.1), box('far', 0.6, 0.6)];

  it('is crowded between two nearby holds', () => {
    expect(crowdedAt([125, 110], holds, 1000, 1000, 10)).toBe(true);
  });

  it('is not crowded on a hold, near only one, or in open wall', () => {
    expect(crowdedAt([110, 110], holds, 1000, 1000, 10)).toBe(false);
    expect(crowdedAt([95, 110], holds, 1000, 1000, 10)).toBe(false);
    expect(crowdedAt([400, 400], holds, 1000, 1000, 10)).toBe(false);
  });
});
