// Ported from vision/tests/js/beta.test.mjs so the phone's planner keeps the PC prototype's guarantees,
// plus tests for recorded sequences and guessed endpoints.
import {
  type BetaHold,
  type BetaInput,
  type BetaPlan,
  betaInputFor,
  type BodyState,
  describeSequence,
  direction,
  estimatePixelsPerMetre,
  guessEndpoints,
  LIMBS,
  planBeta,
  samePlan,
} from '../planner';

// A 1000x2000 px photo at 250 px per metre: a 4 m by 8 m wall. Holds are given in metres from the
// bottom-left corner (y up) and converted to the photo fractions the app stores.
const W = 1000;
const H = 2000;
const PPM = 250;
function hold(id: string, xm: number, ym: number, { size = 0.12, volume = false } = {}): BetaHold & { bbox: { x: number; y: number; width: number; height: number } } {
  const cx = (xm * PPM) / W;
  const cy = 1 - (ym * PPM) / H;
  const w = (size * PPM) / W;
  const h = (size * PPM) / H;
  return { id, center: { x: cx, y: cy }, bbox: { x: cx - w / 2, y: cy - h / 2, width: w, height: h }, is_volume: volume };
}
const input = (holds: BetaHold[], startIds: string[], finishIds: string[], extra: Partial<BetaInput> = {}): BetaInput => ({
  holds,
  imageWidth: W,
  imageHeight: H,
  startIds,
  finishIds,
  ...extra,
});

// A typical vertical problem: start at chest height, footholds below, holds zig-zagging to a top hold.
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

function checkPlan(plan: BetaPlan, holds: BetaHold[], startIds: string[], finishIds: string[]) {
  expect(plan.reason).toBeNull();
  expect(plan.ok).toBe(true);
  const ids = new Set(holds.map((h) => h.id));
  const [first] = plan.steps;
  expect(first.index).toBe(0);
  expect(first.limb).toBeNull();
  // Starts with the hands on the start hold(s)...
  expect(startIds).toContain(first.state.LH);
  expect(startIds).toContain(first.state.RH);
  // ...ends with both hands on the finish...
  const last = plan.steps[plan.steps.length - 1].state;
  expect(finishIds).toContain(last.LH);
  expect(finishIds).toContain(last.RH);
  for (let i = 1; i < plan.steps.length; i += 1) {
    const before = plan.steps[i - 1].state;
    const step = plan.steps[i];
    // ...each move changes exactly one limb, the one it names...
    const changed = LIMBS.filter((limb) => before[limb] !== step.state[limb]);
    expect(changed).toEqual([step.limb]);
    expect(step.to).toBe(step.state[step.limb!]);
    expect(step.text && step.purpose).toBeTruthy();
  }
  // ...and every contact is a confirmed hold (PRD: zero references to absent holds).
  for (const step of plan.steps) {
    for (const limb of LIMBS) {
      const id = step.state[limb];
      if (id != null) expect(ids.has(id)).toBe(true);
    }
  }
}

describe('planBeta', () => {
  it('plans a vertical problem from start to a matched finish', () => {
    const plan = planBeta(input(ladder, ['s'], ['top']), { pixelsPerMetre: PPM });
    checkPlan(plan, ladder, ['s'], ['top']);
    expect([plan.steps[0].state.LF, plan.steps[0].state.RF]).toEqual(['f1', 'f2']);
    const moves = plan.steps.slice(1);
    expect(moves.some((step) => step.limb === 'LF' || step.limb === 'RF')).toBe(true);
    expect(moves.filter((s) => s.limb![1] === 'H').length).toBeGreaterThanOrEqual(4);
    expect(moves.filter((s) => s.limb![1] === 'F').every((s) => s.to !== 'top')).toBe(true);
    expect(plan.steps[plan.steps.length - 1].purpose).toMatch(/Finish/);
  });

  it('is deterministic', () => {
    const a = planBeta(input(ladder, ['s'], ['top']), { pixelsPerMetre: PPM });
    const b = planBeta(input([...ladder].reverse(), ['s'], ['top']), { pixelsPerMetre: PPM });
    expect(samePlan(a, b)).toBe(true);
    expect(a.steps.map((s) => s.text)).toEqual(b.steps.map((s) => s.text));
  });

  it('a split start puts each hand on its own hold, left on the left', () => {
    const holds = [hold('f1', 1.6, 0.3), hold('f2', 2.3, 0.3), hold('sl', 1.6, 1.4), hold('sr', 2.3, 1.45), hold('m', 2.0, 2.1), hold('top', 2.0, 2.8)];
    const plan = planBeta(input(holds, ['sr', 'sl'], ['top']), { pixelsPerMetre: PPM });
    checkPlan(plan, holds, ['sl', 'sr'], ['top']);
    expect(plan.steps[0].state.LH).toBe('sl');
    expect(plan.steps[0].state.RH).toBe('sr');
  });

  it('two finish holds end with one hand on each', () => {
    const holds = [hold('f1', 1.7, 0.3), hold('f2', 2.2, 0.3), hold('s', 2.0, 1.4), hold('m', 2.0, 2.0), hold('tl', 1.7, 2.6), hold('tr', 2.3, 2.6)];
    const plan = planBeta(input(holds, ['s'], ['tl', 'tr']), { pixelsPerMetre: PPM });
    checkPlan(plan, holds, ['s'], ['tl', 'tr']);
    const last = plan.steps[plan.steps.length - 1].state;
    expect(last.LH).not.toBe(last.RH);
  });

  it('plans a traverse', () => {
    const holds = [
      hold('f1', 0.4, 0.4),
      hold('f2', 0.9, 0.45),
      hold('f3', 1.5, 0.4),
      hold('f4', 2.1, 0.45),
      hold('f5', 2.7, 0.4),
      hold('s', 0.6, 1.5),
      hold('h1', 1.2, 1.55),
      hold('h2', 1.8, 1.5),
      hold('h3', 2.4, 1.6),
      hold('end', 3.0, 1.55),
    ];
    const plan = planBeta(input(holds, ['s'], ['end']), { pixelsPerMetre: PPM });
    checkPlan(plan, holds, ['s'], ['end']);
    expect(plan.steps.some((s) => s.limb && s.limb[1] === 'F')).toBe(true);
  });

  it('keeps every hand move within reach', () => {
    const plan = planBeta(input(ladder, ['s'], ['top']), { pixelsPerMetre: PPM });
    const at = new Map(ladder.map((h) => [h.id, h]));
    for (const step of plan.steps.slice(1)) {
      if (step.limb![1] !== 'H' || step.from == null) continue;
      const a = at.get(step.from)!.center;
      const b = at.get(step.to!)!.center;
      const metres = Math.hypot((a.x - b.x) * W, (a.y - b.y) * H) / PPM;
      expect(metres).toBeLessThanOrEqual(1.4 + 1e-9);
    }
  });

  it('a shorter reach never makes a hand move longer than its own limit', () => {
    const plan = planBeta(input(ladder, ['s'], ['top']), { pixelsPerMetre: PPM, reach: 'shorter' });
    checkPlan(plan, ladder, ['s'], ['top']);
    const at = new Map(ladder.map((h) => [h.id, h]));
    for (const step of plan.steps.slice(1)) {
      if (step.limb![1] !== 'H' || step.from == null) continue;
      const a = at.get(step.from)!.center;
      const b = at.get(step.to!)!.center;
      expect(Math.hypot((a.x - b.x) * W, (a.y - b.y) * H) / PPM).toBeLessThanOrEqual(1.4 * 0.88 + 1e-9);
    }
  });

  it('says so when the finish is out of reach instead of inventing a move', () => {
    const holds = [hold('f1', 1.7, 0.3), hold('f2', 2.2, 0.3), hold('s', 2.0, 1.4), hold('top', 2.0, 4.6)];
    const plan = planBeta(input(holds, ['s'], ['top']), { pixelsPerMetre: PPM });
    expect(plan.ok).toBe(false);
    expect(plan.reason).toMatch(/missing/);
    expect(plan.steps).toEqual([]);
  });

  it('asks for missing or unknown start and finish holds', () => {
    expect(planBeta(input(ladder, [], ['top'])).reason).toMatch(/start/);
    expect(planBeta(input(ladder, ['s'], ['nope'])).reason).toMatch(/finish/);
    expect(planBeta(input([], ['s'], ['top'])).reason).toMatch(/no confirmed holds/);
  });

  it('another option avoids the first plan’s moves when it can', () => {
    const holds = [...ladder, hold('a2', 2.25, 1.9), hold('c2', 1.65, 2.5)];
    const first = planBeta(input(holds, ['s'], ['top']), { pixelsPerMetre: PPM });
    const second = planBeta(input(holds, ['s'], ['top']), { pixelsPerMetre: PPM, avoid: [first] });
    checkPlan(second, holds, ['s'], ['top']);
    expect(samePlan(first, second)).toBe(false);
  });

  it('refuses huge merged proposals quickly instead of freezing', () => {
    const many = [];
    for (let i = 0; i < 60; i += 1) many.push(hold(`h${i}`, 0.3 + (i % 10) * 0.35, 0.3 + Math.floor(i / 10) * 0.6));
    const started = Date.now();
    const plan = planBeta(input(many, ['h0'], ['h59']), { pixelsPerMetre: PPM });
    expect(plan.ok).toBe(false);
    expect(plan.reason).toMatch(/merged/);
    expect(Date.now() - started).toBeLessThan(200);
  });

  it('gives up within its time budget', () => {
    const many = [];
    for (let i = 0; i < 40; i += 1) many.push(hold(`h${i}`, 0.3 + (i % 8) * 0.4, 0.3 + Math.floor(i / 8) * 0.45));
    const started = Date.now();
    const plan = planBeta(input(many, ['h9'], ['h38']), { pixelsPerMetre: PPM, timeBudgetMs: 50 });
    expect(Date.now() - started).toBeLessThan(1500);
    if (!plan.ok) expect(plan.reason).toMatch(/too many holds|missing/);
  });
});

describe('endpoints and scale', () => {
  it('guesses the finish as the highest hold and leaves room for feet under the start', () => {
    const guess = guessEndpoints({ holds: ladder, imageWidth: W, imageHeight: H });
    expect(guess.finishIds).toEqual(['top']);
    expect(guess.startIds).toEqual(['s']);
  });

  it('uses marked endpoints and reports which ones it had to guess', () => {
    const marked = betaInputFor(ladder, { start_hold_ids: ['s'], finish_hold_ids: [], wall_style: 'vertical' }, { width: W, height: H });
    expect(marked.input.startIds).toEqual(['s']);
    expect(marked.input.finishIds).toEqual(['top']);
    expect(marked.guessed).toEqual(['finish']);
    const none = betaInputFor(ladder, { start_hold_ids: [], finish_hold_ids: [], wall_style: null }, { width: W, height: H });
    expect(none.guessed).toEqual(['start', 'finish']);
  });

  it('scale estimate from hold size and spacing lands near the true scale', () => {
    const points = ladder.map((h) => ({ x: h.center.x * W, y: h.center.y * H, size: Math.max(h.bbox.width * W, h.bbox.height * H) }));
    const estimate = estimatePixelsPerMetre(points);
    expect(estimate).toBeGreaterThan(PPM * 0.6);
    expect(estimate).toBeLessThan(PPM * 1.6);
  });

  it('direction words', () => {
    expect(direction(0, 1)).toBe('up');
    expect(direction(1, 1)).toBe('up and right');
    expect(direction(-1, 0)).toBe('left');
    expect(direction(0.2, -1)).toBe('down');
    expect(direction(0, 0)).toBe('in place');
  });
});

describe('describeSequence (a climber’s own beta)', () => {
  const start: BodyState = { LH: 's', RH: 's', LF: 'f1', RF: 'f2' };
  const states: BodyState[] = [start, { ...start, RH: 'b' }, { ...start, RH: 'b', LH: 'c' }, { ...start, RH: 'top', LH: 'c' }, { ...start, RH: 'top', LH: 'top' }];

  it('describes each recorded move in the same words as a suggestion', () => {
    const plan = describeSequence(input(ladder, [], [], { wallStyle: 'overhang' }), states);
    expect(plan.ok).toBe(true);
    expect(plan.steps).toHaveLength(5);
    expect(plan.steps[0].title).toBe('Start position');
    expect(plan.steps[0].cue).toMatch(/Steep wall/);
    expect(plan.steps[1]).toMatchObject({ limb: 'RH', from: 's', to: 'b', title: 'Right hand' });
    expect(plan.steps[4].text).toMatch(/^Match/);
    expect(plan.steps[4].purpose).toMatch(/Finish/);
  });

  it('rejects a step that moves two limbs at once', () => {
    const plan = describeSequence(input(ladder, [], []), [start, { ...start, RH: 'b', LH: 'a' }]);
    expect(plan.ok).toBe(false);
    expect(plan.reason).toMatch(/one hand or foot/);
  });

  it('rejects holds that are no longer part of the problem', () => {
    const plan = describeSequence(input(ladder, [], []), [start, { ...start, RH: 'gone' }]);
    expect(plan.ok).toBe(false);
    expect(plan.reason).toMatch(/no longer part/);
  });

  it('needs a start', () => {
    expect(describeSequence(input(ladder, [], []), []).reason).toMatch(/start position/);
  });
});
