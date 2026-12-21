import { DIFFICULTIES } from '@/db/repository';
import { WALL_STYLES } from '@/session/draft';

import { allCues, chooseCues, cueById, stuckMove } from '../cues';
import { type BetaHold, planBeta } from '../planner';

const W = 1000;
const H = 2000;
const PPM = 250;
const hold = (id: string, xm: number, ym: number): BetaHold => ({
  id,
  center: { x: (xm * PPM) / W, y: 1 - (ym * PPM) / H },
  bbox: { width: (0.12 * PPM) / W, height: (0.12 * PPM) / H },
});
const ladder = [
  hold('f1', 1.7, 0.3),
  hold('f2', 2.2, 0.35),
  hold('f3', 1.8, 0.85),
  hold('f4', 2.3, 0.9),
  hold('s', 2.0, 1.4),
  hold('a', 1.6, 1.95),
  hold('b', 2.35, 2.45),
  hold('c', 1.75, 2.95),
  hold('d', 2.3, 3.45),
  hold('top', 2.0, 3.95),
];
const photo = { width: W, height: H };
const rightward = { limb: 'RH' as const, fromId: 'a', toId: 'b', dx: 0.8, dy: 0.3, distance: 0.85 };
const leftward = { ...rightward, dx: -0.8 };

describe('the cue library', () => {
  it('gives every cue one instruction, one observable check and an explanation', () => {
    const cues = allCues();
    expect(new Set(cues.map((cue) => cue.id)).size).toBe(cues.length);
    for (const cue of cues) {
      expect(cue.title.length).toBeGreaterThan(5);
      expect(cue.instruction).toMatch(/\.$/);
      expect(cue.check).toMatch(/\?$/);
      expect(cue.explanation.length).toBeGreaterThan(40);
    }
  });

  it('phrases cues that depend on unseen hold shape conditionally', () => {
    for (const id of ['toe-hook', 'heel-hook', 'gaston']) expect(cueById(id)?.instruction).toMatch(/^If /);
  });

  it('always has something to suggest for every difficulty and wall style', () => {
    for (const difficulty of [...DIFFICULTIES, null]) {
      for (const wallStyle of [...WALL_STYLES, null]) {
        for (const move of [rightward, leftward, null]) {
          expect(chooseCues({ difficulty, wallStyle, move }).length).toBeGreaterThan(0);
        }
      }
    }
  });
});

describe('chooseCues', () => {
  it('suggests the opposite flag for a sideways reach that swung off (PRD example)', () => {
    expect(chooseCues({ difficulty: 'Swung off', wallStyle: 'vertical', move: rightward })[0]).toMatchObject({ id: 'flag-left', title: 'Try a left flag' });
    expect(chooseCues({ difficulty: 'Swung off', wallStyle: 'vertical', move: leftward })[0].id).toBe('flag-right');
  });

  it('keeps feet on a steep wall by pulling with the toes, then a toe hook', () => {
    const ids = chooseCues({ difficulty: 'Feet cut', wallStyle: 'roof', move: rightward }).map((cue) => cue.id);
    expect(ids.slice(0, 2)).toEqual(['pull-toes', 'toe-hook']);
  });

  it('a reach that is too far tries a backstep toward it, then a high step', () => {
    const ids = chooseCues({ difficulty: "Couldn't reach", wallStyle: 'vertical', move: rightward }).map((cue) => cue.id);
    expect(ids.slice(0, 2)).toEqual(['backstep-right', 'high-step']);
    expect(chooseCues({ difficulty: "Couldn't reach", wallStyle: 'vertical', move: null })[0].id).toBe('high-step');
  });

  it('weights the feet on a slab', () => {
    expect(chooseCues({ difficulty: 'Slipped', wallStyle: 'slab', move: null })[0].id).toBe('weight-over-feet');
  });

  it('suggests something new each time and drops cues that didn’t help', () => {
    const context = { difficulty: 'Swung off', wallStyle: 'overhang', move: rightward };
    const first = chooseCues(context);
    const second = chooseCues(context, [{ cueId: first[0].id, feedback: null }]);
    expect(second[0].id).not.toBe(first[0].id);
    expect(second.map((cue) => cue.id)).toContain(first[0].id);
    const third = chooseCues(context, [{ cueId: first[0].id, feedback: 'no' }]);
    expect(third.map((cue) => cue.id)).not.toContain(first[0].id);
  });

  it('never runs dry', () => {
    const history = allCues().map((cue) => ({ cueId: cue.id, feedback: 'no' }));
    expect(chooseCues({ difficulty: 'Pumped', wallStyle: null, move: null }, history)).toHaveLength(1);
  });
});

describe('stuckMove', () => {
  it('finds the planned hand move off the last controlled hold', () => {
    const plan = planBeta({ holds: ladder, imageWidth: W, imageHeight: H, startIds: ['s'], finishIds: ['top'] }, { pixelsPerMetre: PPM });
    const step = plan.steps.find((item) => (item.limb === 'LH' || item.limb === 'RH') && item.from === 'a');
    const move = stuckMove('a', plan, ladder, photo);
    expect(move).not.toBeNull();
    if (step) expect(move).toMatchObject({ fromId: 'a', toId: step.to, limb: step.limb });
    expect(move!.distance).toBeGreaterThan(0.2);
    expect(move!.distance).toBeLessThan(1.5);
  });

  it('falls back to the nearest hold above when there is no plan', () => {
    const move = stuckMove('a', null, ladder, photo);
    expect(move).toMatchObject({ fromId: 'a', toId: 'b', limb: 'RH' });
    expect(move!.dx).toBeGreaterThan(0);
    expect(move!.dy).toBeGreaterThan(0);
  });

  it('knows nothing without a last hold, an unknown hold or nothing above', () => {
    expect(stuckMove(null, null, ladder, photo)).toBeNull();
    expect(stuckMove('missing', null, ladder, photo)).toBeNull();
    expect(stuckMove('top', null, ladder, photo)).toBeNull();
  });
});
