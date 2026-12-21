import { cornerNear, frameFromCorners, insideFrame, MIN_FRAME, moveCorner, moveFrame } from '../frame';

describe('framing', () => {
  it('builds a frame from corners in any order, clamped to the photo', () => {
    expect(frameFromCorners(0.8, 0.9, 0.2, 0.1)).toEqual({ x: 0.2, y: 0.1, width: expect.closeTo(0.6), height: expect.closeTo(0.8) });
    expect(frameFromCorners(-0.5, -0.5, 1.5, 1.5)).toEqual({ x: 0, y: 0, width: 1, height: 1 });
  });

  it('never shrinks below the minimum size', () => {
    const tiny = frameFromCorners(0.5, 0.5, 0.5, 0.5);
    expect(tiny.width).toBeCloseTo(MIN_FRAME);
    expect(tiny.height).toBeCloseTo(MIN_FRAME);
  });

  it('moves one corner and keeps the opposite one', () => {
    const frame = { x: 0.2, y: 0.2, width: 0.6, height: 0.6 };
    const moved = moveCorner(frame, 'tl', 0.1, 0.05);
    expect(moved.x).toBeCloseTo(0.1);
    expect(moved.y).toBeCloseTo(0.05);
    expect(moved.x + moved.width).toBeCloseTo(0.8);
    expect(moved.y + moved.height).toBeCloseTo(0.8);
    // Dragging a corner past its opposite stops at the minimum size.
    const pushed = moveCorner(frame, 'br', 0.0, 0.0);
    expect(pushed.x).toBeCloseTo(0.2);
    expect(pushed.width).toBeCloseTo(MIN_FRAME);
  });

  it('moves the whole frame without leaving the photo', () => {
    const frame = { x: 0.2, y: 0.2, width: 0.5, height: 0.5 };
    expect(moveFrame(frame, 0.1, -0.1)).toEqual({ x: expect.closeTo(0.3), y: expect.closeTo(0.1), width: 0.5, height: 0.5 });
    expect(moveFrame(frame, 5, 5)).toEqual({ x: 0.5, y: 0.5, width: 0.5, height: 0.5 });
  });

  it('finds the corner under a finger and tells inside from outside', () => {
    const frame = { x: 0.2, y: 0.2, width: 0.6, height: 0.6 };
    expect(cornerNear(frame, 0.21, 0.19, 0.05, 0.05)).toBe('tl');
    expect(cornerNear(frame, 0.79, 0.81, 0.05, 0.05)).toBe('br');
    expect(cornerNear(frame, 0.5, 0.5, 0.05, 0.05)).toBeNull();
    expect(insideFrame(frame, 0.5, 0.5)).toBe(true);
    expect(insideFrame(frame, 0.1, 0.5)).toBe(false);
  });
});
