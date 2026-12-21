// Suggested beta for a confirmed problem: which hand or foot moves to which hold, in order.
//
// A deterministic search over the climber's confirmed holds (PRD "Milestone 2"), ported from the PC
// prototype (vision/web/js/beta.js, tested by vision/tests/js/beta.test.mjs). It proposes contacts
// only. It cannot see grip shape, wall angle or friction, and a photo has no scale, so distances are
// relative estimates and every plan is a hypothesis for the climber to test.

export type Limb = 'LH' | 'RH' | 'LF' | 'RF';
export const LIMBS: readonly Limb[] = ['LH', 'RH', 'LF', 'RF'];
export const LIMB_NAMES: Record<Limb, string> = { LH: 'left hand', RH: 'right hand', LF: 'left foot', RF: 'right foot' };

/** Reach scaling for "Another option" style preferences. Average is a climber of about 1.7 m. */
export type Reach = 'shorter' | 'average' | 'taller';
export const REACH: Record<Reach, number> = { shorter: 0.88, average: 1, taller: 1.1 };

export interface BetaHold {
  id: string;
  center: { x: number; y: number };
  bbox: { width: number; height: number };
  is_volume?: boolean;
}

export interface BetaInput {
  /** The confirmed holds only, in fractions of the upright photo. */
  holds: readonly BetaHold[];
  imageWidth: number;
  imageHeight: number;
  /** One hold (both hands) or two (split start). */
  startIds: readonly string[];
  /** One hold (match) or two. */
  finishIds: readonly string[];
  wallStyle?: string | null;
}

/** Where each limb is. Hands are always on a hold; a foot may be smearing (null). */
export interface BodyState {
  LH: string;
  RH: string;
  LF: string | null;
  RF: string | null;
}

export interface BetaStep {
  index: number;
  /** The limb that moves; null for the start position. */
  limb: Limb | null;
  from: string | null;
  to: string | null;
  state: BodyState;
  title: string;
  text: string;
  purpose: string;
  cue: string | null;
}

export type BetaPlan =
  | { ok: true; reason: null; start: BodyState; steps: BetaStep[]; notes: string[]; pixelsPerMetre: number }
  | { ok: false; reason: string; start: null; steps: BetaStep[]; notes: string[] };

export interface PlanOptions {
  reach?: Reach;
  /** Earlier plans; their moves cost more, giving another option. */
  avoid?: readonly BetaPlan[];
  /** Override the scale estimate (tests, or a calibrated photo). */
  pixelsPerMetre?: number;
  timeBudgetMs?: number;
}

// Limits in metres for an average climber. Hard limits reject a position; "easy" limits start costing.
const LIMITS = {
  handSpan: 1.5,
  handSpanEasy: 1.0,
  stretch: 2.15, // highest hand above lowest foot (about 1.27 x height)
  stretchEasy: 1.75,
  handFoot: 2.1,
  footSpan: 1.3,
  footSpanEasy: 0.8,
  footBelow: 0.15, // a foot stays at least this far below the lower hand
  handMove: 1.4,
  handMoveEasy: 0.95,
};
type Limits = typeof LIMITS;

const MAX_EXPANSIONS = 60000;
/** More than this is almost always several problems merged together. */
export const MAX_BETA_HOLDS = 40;
/** Keep the phone responsive; give up rather than freeze. */
const TIME_BUDGET_MS = 1500;

interface Point {
  id: string;
  x: number;
  y: number;
  size: number;
  volume: boolean;
}

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
const capitalise = (text: string) => text[0].toUpperCase() + text.slice(1);

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  if (!n) return NaN;
  return n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
}

/**
 * Pixels per metre, estimated from the problem itself because a photo has no scale.
 * Typical hold size (about 13 cm) and spacing to the nearest hold (about 45 cm) give two rough
 * estimates; their geometric mean is steadier than either. Treat the result as relative.
 */
export function estimatePixelsPerMetre(points: readonly { x: number; y: number; size: number }[]): number {
  const sizes = points.map((point) => point.size).filter((size) => size > 0);
  const nearest = points.map((point, index) =>
    Math.min(...points.filter((_, other) => other !== index).map((other) => Math.hypot(point.x - other.x, point.y - other.y))),
  );
  const fromSize = sizes.length ? median(sizes) / 0.13 : NaN;
  const fromSpacing = points.length >= 2 ? median(nearest) / 0.45 : NaN;
  if (Number.isFinite(fromSize) && Number.isFinite(fromSpacing)) return Math.sqrt(fromSize * fromSpacing);
  if (Number.isFinite(fromSpacing) && fromSpacing > 0) return fromSpacing;
  if (Number.isFinite(fromSize) && fromSize > 0) return fromSize;
  return 1;
}

type HeapItem = [priority: number, sequence: number, cost: number, state: BodyState];

class Heap {
  private items: HeapItem[] = [];
  get size() {
    return this.items.length;
  }
  private static less(a: HeapItem, b: HeapItem) {
    return a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
  }
  push(item: HeapItem) {
    const items = this.items;
    items.push(item);
    let index = items.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (!Heap.less(items[index], items[parent])) break;
      [items[index], items[parent]] = [items[parent], items[index]];
      index = parent;
    }
  }
  pop(): HeapItem {
    const items = this.items;
    const top = items[0];
    const last = items.pop() as HeapItem;
    if (items.length) {
      items[0] = last;
      let index = 0;
      for (;;) {
        const left = index * 2 + 1;
        const right = left + 1;
        let best = index;
        if (left < items.length && Heap.less(items[left], items[best])) best = left;
        if (right < items.length && Heap.less(items[right], items[best])) best = right;
        if (best === index) break;
        [items[index], items[best]] = [items[best], items[index]];
        index = best;
      }
    }
    return top;
  }
}

export const stateKey = (state: BodyState) => `${state.LH}|${state.RH}|${state.LF ?? '-'}|${state.RF ?? '-'}`;

function failure(reason: string): BetaPlan {
  return { ok: false, reason, start: null, steps: [], notes: [] };
}

interface Prepared {
  P: Map<string, Point>;
  ids: string[];
  L: Limits;
  factor: number;
  starts: string[];
  finishes: string[];
  finishSet: Set<string>;
  pixelsPerMetre: number;
}

/** Shared validation and scaling for planning and for describing a recorded sequence. */
function prepare(input: BetaInput, options: PlanOptions): Prepared | string {
  const { holds, imageWidth, imageHeight, startIds, finishIds } = input;
  if (!holds.length) return 'There are no confirmed holds to plan with.';
  if (holds.length > MAX_BETA_HOLDS) {
    return `This problem has ${holds.length} holds, which usually means several problems are merged. Mark the start and finish in Edit holds to narrow it down.`;
  }
  if (!(imageWidth > 0 && imageHeight > 0)) return 'The photo size is missing.';
  const ordered = [...holds].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const known = new Set(ordered.map((hold) => hold.id));
  const starts = [...new Set(startIds)].filter((id) => known.has(id)).slice(0, 2);
  const finishes = [...new Set(finishIds)].filter((id) => known.has(id)).slice(0, 2);
  if (!starts.length) return 'Mark the start hold first.';
  if (!finishes.length) return 'Mark the finish hold first.';

  // Image pixels with y pointing up, then metres.
  const raw: Point[] = ordered.map((hold) => ({
    id: hold.id,
    x: hold.center.x * imageWidth,
    y: -hold.center.y * imageHeight,
    size: Math.max(hold.bbox.width * imageWidth, hold.bbox.height * imageHeight),
    volume: Boolean(hold.is_volume),
  }));
  const sizing = raw.filter((point) => !point.volume);
  const pixelsPerMetre = options.pixelsPerMetre || estimatePixelsPerMetre(sizing.length ? sizing : raw);
  const P = new Map(raw.map((point) => [point.id, { ...point, x: point.x / pixelsPerMetre, y: point.y / pixelsPerMetre }]));
  const factor = REACH[options.reach ?? 'average'] ?? 1;
  const L = Object.fromEntries(Object.entries(LIMITS).map(([key, value]) => [key, key === 'footBelow' ? value : value * factor])) as Limits;
  return { P, ids: ordered.map((hold) => hold.id), L, factor, starts, finishes, finishSet: new Set(finishes), pixelsPerMetre };
}

/** Plan a sequence of contacts from the start to the finish. */
export function planBeta(input: BetaInput, options: PlanOptions = {}): BetaPlan {
  const prepared = prepare(input, options);
  if (typeof prepared === 'string') return failure(prepared);
  const { P, ids, L, factor, starts, finishes, finishSet } = prepared;
  const at = (id: string) => P.get(id) as Point;
  const finishPoints = finishes.map(at);
  const avoid = new Set((options.avoid ?? []).flatMap((plan) => plan.steps.filter((step) => step.limb).map((step) => `${step.limb}>${step.to}`)));

  // ----- start position
  const startPoints = starts.map(at).sort((a, b) => a.x - b.x);
  const start: BodyState = { LH: startPoints[0].id, RH: startPoints[startPoints.length - 1].id, LF: null, RF: null };
  const handsLow = Math.min(...startPoints.map((point) => point.y));
  const handsMid = startPoints.reduce((sum, point) => sum + point.x, 0) / startPoints.length;
  const footOptions = ids
    .filter((id) => !starts.includes(id) && !finishSet.has(id))
    .map(at)
    .filter((point) => point.y <= handsLow - 0.35 && point.y >= handsLow - L.stretchEasy && Math.abs(point.x - handsMid) <= 0.9 * factor);
  let bestFeet: { cost: number; LF: string; RF: string } | null = null;
  for (const a of footOptions) {
    for (const b of footOptions) {
      if (a === b || a.x > b.x || dist(a, b) > L.footSpan) continue;
      const cost = Math.abs((a.y + b.y) / 2 - (handsLow - 1.0)) + 0.6 * Math.abs(Math.abs(b.x - a.x) - 0.45) + 0.4 * Math.abs((a.x + b.x) / 2 - handsMid);
      if (!bestFeet || cost < bestFeet.cost) bestFeet = { cost, LF: a.id, RF: b.id };
    }
  }
  if (bestFeet) {
    start.LF = bestFeet.LF;
    start.RF = bestFeet.RF;
  } else if (footOptions.length) {
    const single = [...footOptions].sort((a, b) => Math.abs(a.y - (handsLow - 1.0)) - Math.abs(b.y - (handsLow - 1.0)))[0];
    start[single.x < handsMid ? 'LF' : 'RF'] = single.id;
  }

  // ----- search
  const valid = (state: BodyState) => {
    const lh = at(state.LH);
    const rh = at(state.RH);
    if (dist(lh, rh) > L.handSpan) return false;
    const lowHand = Math.min(lh.y, rh.y);
    const highHand = Math.max(lh.y, rh.y);
    for (const foot of [state.LF, state.RF]) {
      if (foot == null) continue;
      if (foot === state.LH || foot === state.RH) return false;
      const point = at(foot);
      if (point.y > lowHand - L.footBelow) return false;
      if (highHand - point.y > L.stretch) return false;
      if (dist(point, lh) > L.handFoot || dist(point, rh) > L.handFoot) return false;
    }
    if (state.LF != null && state.RF != null && dist(at(state.LF), at(state.RF)) > L.footSpan) return false;
    return true;
  };

  const strain = (state: BodyState) => {
    const lh = at(state.LH);
    const rh = at(state.RH);
    let cost = 0;
    const span = dist(lh, rh);
    if (span > L.handSpanEasy) cost += 2 * (span - L.handSpanEasy);
    if (lh.x > rh.x + 0.1) cost += 1.5; // crossed hands
    const feet = [state.LF, state.RF].filter((foot): foot is string => foot != null).map(at);
    cost += 0.8 * (2 - feet.length); // smearing instead of a confirmed foothold
    if (!feet.length) cost += 0.6; // no feet on holds at all
    if (feet.length) {
      const stretch = Math.max(lh.y, rh.y) - Math.min(...feet.map((foot) => foot.y));
      if (stretch > L.stretchEasy) cost += 2.5 * (stretch - L.stretchEasy);
      const offset = Math.abs((lh.x + rh.x) / 2 - feet.reduce((sum, foot) => sum + foot.x, 0) / feet.length);
      if (offset > 0.45) cost += 1.2 * (offset - 0.45);
    }
    if (feet.length === 2) {
      const [lf, rf] = feet;
      const spread = dist(lf, rf);
      if (spread > L.footSpanEasy) cost += 1.5 * (spread - L.footSpanEasy);
      if (lf.x > rf.x + 0.1) cost += 2; // crossed feet
      if (state.LF === state.RF) cost += 0.8;
    }
    return cost;
  };

  const moveCost = (state: BodyState, next: BodyState, limb: Limb) => {
    const isHand = limb[1] === 'H';
    const current = state[limb];
    const from = current == null ? null : at(current);
    const to = at(next[limb] as string);
    const moved = from ? dist(from, to) : 0;
    let cost = 1 + 0.4 * moved;
    if (isHand) {
      if (moved > L.handMove) return Infinity;
      if (moved > L.handMoveEasy) cost += 3 * (moved - L.handMoveEasy); // two normal moves beat one big lunge
      const drop = (from as Point).y - to.y;
      if (drop > 0.2) cost += 1 + 2 * drop;
      if (to.volume) cost += 1;
      const other = limb === 'LH' ? next.RH : next.LH;
      if (other === next[limb] && !finishSet.has(next[limb] as string)) cost += 1.5; // matching mid-problem
    } else if (from && from.y - to.y > 0.1) {
      cost += 0.6 + (from.y - to.y);
    }
    if (avoid.has(`${limb}>${next[limb]}`)) cost += 1.2;
    return cost + strain(next);
  };

  const isGoal = (state: BodyState) =>
    finishes.length === 1 ? state.LH === finishes[0] && state.RH === finishes[0] : finishSet.has(state.LH) && finishSet.has(state.RH) && state.LH !== state.RH;

  const heuristic = (state: BodyState) => {
    let total = 0;
    for (const hand of ['LH', 'RH'] as const) {
      const point = at(state[hand]);
      const gap = Math.min(...finishPoints.map((finish) => dist(point, finish)));
      if (gap > 1e-9) total += Math.ceil(gap / L.handMove) + 0.4 * gap;
    }
    return total;
  };

  const heap = new Heap();
  const best = new Map<string, number>();
  const parent = new Map<string, { key: string; limb: Limb; state: BodyState } | null>();
  const startKey = stateKey(start);
  best.set(startKey, 0);
  parent.set(startKey, null);
  let sequence = 0;
  heap.push([heuristic(start), sequence++, 0, start]);
  let goal: BodyState | null = null;
  let expansions = 0;
  let outOfTime = false;
  const deadline = Date.now() + (options.timeBudgetMs ?? TIME_BUDGET_MS);
  while (heap.size) {
    const [, , cost, state] = heap.pop();
    const key = stateKey(state);
    if (cost > (best.get(key) as number) + 1e-9) continue;
    if (isGoal(state)) {
      goal = state;
      break;
    }
    if (++expansions > MAX_EXPANSIONS || (expansions % 512 === 0 && Date.now() > deadline)) {
      outOfTime = true;
      break;
    }
    for (const limb of LIMBS) {
      const isHand = limb[1] === 'H';
      for (const id of ids) {
        if (state[limb] === id) continue;
        if (isHand && (id === state.LF || id === state.RF)) continue;
        if (!isHand && (finishSet.has(id) || id === state.LH || id === state.RH)) continue;
        const next: BodyState = { ...state, [limb]: id };
        if (!valid(next)) continue;
        const step = moveCost(state, next, limb);
        if (!Number.isFinite(step)) continue;
        const total = cost + step;
        const nextKey = stateKey(next);
        const known = best.get(nextKey);
        if (known !== undefined && known <= total + 1e-9) continue;
        best.set(nextKey, total);
        parent.set(nextKey, { key, limb, state });
        heap.push([total + heuristic(next), sequence++, total, next]);
      }
    }
  }
  if (!goal) {
    return failure(
      outOfTime
        ? "This problem has too many holds to plan quickly. Remove holds that aren't part of it."
        : "Couldn't link the start to the finish within a normal reach. A hold may be missing: check the holds, or add the missing one.",
    );
  }

  const states: BodyState[] = [goal];
  for (let link = parent.get(stateKey(goal)); link; link = parent.get(link.key)) states.unshift(link.state);
  return describe(states, prepared, input.wallStyle ?? null, Boolean(options.pixelsPerMetre));
}

function describe(states: BodyState[], prepared: Prepared, wallStyle: string | null, calibrated: boolean): BetaPlan {
  const context = { ...prepared, wallStyle };
  const steps = [describeStart(states[0], context)];
  for (let index = 1; index < states.length; index += 1) {
    const before = states[index - 1];
    const after = states[index];
    const limb = LIMBS.find((name) => before[name] !== after[name]) as Limb;
    steps.push(describeMove(index, limb, before, after, context, index === states.length - 1));
  }
  const notes = ["Suggested from hold positions only. It can't see hold shape, wall angle or friction."];
  if (!calibrated) notes.push('Distances are estimated from hold size and spacing, not measured.');
  return { ok: true, reason: null, start: states[0], steps, notes, pixelsPerMetre: prepared.pixelsPerMetre };
}

/**
 * Words for a sequence the climber recorded themselves ("save their own beta", PRD step 7). Each
 * state after the first must change exactly one limb, and every contact must be a confirmed hold.
 */
export function describeSequence(input: BetaInput, states: readonly BodyState[]): BetaPlan {
  if (!states.length) return failure('Record the start position first.');
  const startIds = [...new Set([states[0].LH, states[0].RH])];
  const last = states[states.length - 1];
  const prepared = prepare({ ...input, startIds, finishIds: [...new Set([last.LH, last.RH])] }, {});
  if (typeof prepared === 'string') return failure(prepared);
  for (const state of states) {
    for (const limb of LIMBS) {
      const id = state[limb];
      if (id != null && !prepared.P.has(id)) return failure('This beta uses a hold that is no longer part of the problem. Record it again.');
    }
  }
  for (let index = 1; index < states.length; index += 1) {
    const changed = LIMBS.filter((limb) => states[index - 1][limb] !== states[index][limb]);
    if (changed.length !== 1) return failure('Each move changes one hand or foot.');
  }
  return describe([...states], prepared, input.wallStyle ?? null, false);
}

/**
 * Start and finish when the climber hasn't marked them: the finish is the highest hold; the start
 * is the lowest hold with room for feet below it (about 0.7 m), otherwise simply the lowest hold.
 */
export function guessEndpoints({ holds, imageWidth, imageHeight }: Pick<BetaInput, 'holds' | 'imageWidth' | 'imageHeight'>): {
  startIds: string[];
  finishIds: string[];
} {
  const usable = holds.filter((hold) => !hold.is_volume);
  const pool = usable.length ? usable : holds;
  if (!pool.length || !(imageWidth > 0 && imageHeight > 0)) return { startIds: [], finishIds: [] };
  const points = pool.map((hold) => ({
    id: hold.id,
    x: hold.center.x * imageWidth,
    y: -hold.center.y * imageHeight,
    size: Math.max(hold.bbox.width * imageWidth, hold.bbox.height * imageHeight),
  }));
  const metre = estimatePixelsPerMetre(points);
  const byHeight = [...points].sort((a, b) => a.y - b.y || (a.id < b.id ? -1 : 1));
  const lowest = byHeight[0];
  const finish = byHeight[byHeight.length - 1];
  const start = byHeight.find((point) => point.y - lowest.y >= 0.7 * metre && point !== finish) ?? lowest;
  return { startIds: [start.id], finishIds: [finish.id] };
}

/** True when two plans make the same moves in the same order. */
export function samePlan(a: BetaPlan | null | undefined, b: BetaPlan | null | undefined): boolean {
  if (!a?.ok || !b?.ok || a.steps.length !== b.steps.length) return false;
  return a.steps.every((step, index) => stateKey(step.state) === stateKey(b.steps[index].state));
}

// ----- words

/** "up and right" for a vector in metres with y pointing up. */
export function direction(dx: number, dy: number): string {
  if (Math.hypot(dx, dy) < 0.05) return 'in place';
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  const sectors = ['right', 'up and right', 'up', 'up and left', 'left', 'down and left', 'down', 'down and right'];
  return sectors[Math.round(((angle + 360) % 360) / 45) % 8];
}

function relativeSide(point: { x: number }, reference: { x: number }) {
  const dx = point.x - reference.x;
  if (Math.abs(dx) < 0.12) return '';
  return dx < 0 ? ' and left' : ' and right';
}

type Context = Prepared & { wallStyle: string | null };

function describeStart(state: BodyState, { P, starts, wallStyle }: Context): BetaStep {
  const at = (id: string) => P.get(id) as Point;
  const hands = starts.length === 1 || state.LH === state.RH ? 'Both hands on the start hold.' : 'Left hand on the left start hold, right hand on the right one.';
  const handsLow = Math.min(at(state.LH).y, at(state.RH).y);
  const handsMid = { x: (at(state.LH).x + at(state.RH).x) / 2, y: handsLow };
  const footText = (name: Limb, id: string) => `${capitalise(LIMB_NAMES[name])} on the hold below${relativeSide(at(id), handsMid)}.`;
  let feet: string;
  if (state.LF && state.RF) feet = `${footText('LF', state.LF)} ${footText('RF', state.RF)}`;
  else if (state.LF || state.RF) {
    const name: Limb = state.LF ? 'LF' : 'RF';
    feet = `${footText(name, state[name] as string)} Smear your other foot on the wall.`;
  } else feet = 'No confirmed footholds below the start: smear your feet on the wall.';
  let cue: string | null = null;
  if (wallStyle === 'overhang' || wallStyle === 'roof') cue = 'Steep wall: keep your toes pressing into the holds so your feet stay on.';
  else if (wallStyle === 'slab') cue = 'Slab: keep your weight over your feet and trust them.';
  return { index: 0, limb: null, from: null, to: null, state, title: 'Start position', text: `${hands} ${feet}`, purpose: 'Get settled before the first move.', cue };
}

function describeMove(index: number, limb: Limb, before: BodyState, after: BodyState, { P, finishSet, finishes }: Context, last: boolean): BetaStep {
  const at = (id: string) => P.get(id) as Point;
  const isHand = limb[1] === 'H';
  const name = LIMB_NAMES[limb];
  const otherHand = limb === 'LH' ? 'right hand' : 'left hand';
  const fromId = before[limb];
  const toId = after[limb] as string;
  const fromPoint = fromId == null ? null : at(fromId);
  const toPoint = at(toId);
  const moved = fromPoint ? dist(fromPoint, toPoint) : 0;
  const dx = fromPoint ? toPoint.x - fromPoint.x : 0;
  const dy = fromPoint ? toPoint.y - fromPoint.y : 0;
  const way = fromPoint ? direction(dx, dy) : 'onto a hold';
  let size = '';
  if (isHand && moved > 1.0) size = ', a long reach';
  else if (moved > 0 && moved < 0.35) size = ', a short move';

  const otherId = limb === 'LH' ? after.RH : limb === 'RH' ? after.LH : null;
  const matching = isHand && otherId === toId;
  const toFinish = isHand && finishSet.has(toId);
  let text = `${capitalise(name)} ${way}${size}.`;
  if (matching) text = `Match: ${name} onto the same hold as your ${otherHand}.`;
  if (!fromPoint) text = `Place your ${name} on the marked hold.`;

  let purpose: string;
  if (last && finishes.length === 1) purpose = 'Finish: both hands on the top hold, in control.';
  else if (last) purpose = 'Finish: both hands on the finish holds, in control.';
  else if (toFinish) purpose = 'Reach the finish hold.';
  else if (matching) purpose = `Frees your ${otherHand} for the next hold.`;
  else if (!isHand && dy > 0.15) purpose = 'Brings your feet up so the next reach is shorter.';
  else if (!isHand) purpose = 'Moves your weight under the next reach.';
  else if (isHand && at(after.LH).x > at(after.RH).x + 0.1) purpose = `Cross over your ${otherHand} to keep it on for the next move.`;
  else if (isHand && dy > 0.15) purpose = `Gains height while your ${otherHand} holds you on.`;
  else if (isHand && dy < -0.2) purpose = 'Repositions lower for a better angle on the next move.';
  else purpose = 'Moves you along towards the finish.';

  let cue: string | null = null;
  const feet = [after.LF, after.RF].filter((foot): foot is string => foot != null).map(at);
  if (isHand && moved > 0.9) {
    cue = 'If it feels too far, bring a foot higher first and stand up into the reach.';
  } else if (isHand && feet.length && Math.abs(dx) > 0.3) {
    const feetMid = feet.reduce((sum, foot) => sum + foot.x, 0) / feet.length;
    const reachingAway = (dx > 0 && toPoint.x > feetMid + 0.4) || (dx < 0 && toPoint.x < feetMid - 0.4);
    if (reachingAway) {
      const hip = dx > 0 ? 'left' : 'right';
      cue = `If your body swings out, turn your ${hip} hip into the wall as you reach.`;
    }
  } else if (!isHand && feet.length) {
    const lowHand = Math.min(at(after.LH).y, at(after.RH).y);
    if (lowHand - toPoint.y < 0.6) cue = 'High step: get your hips over that foot before you stand up.';
  }
  if (last && !cue) cue = "Hold the finish with both hands until you're in control.";

  return { index, limb, from: fromId, to: toId, state: after, title: capitalise(name), text, purpose, cue };
}

/** The holds in a problem as the planner needs them, with marked or guessed endpoints. */
export function betaInputFor(
  holds: readonly BetaHold[],
  confirmed: { start_hold_ids: readonly string[]; finish_hold_ids: readonly string[]; wall_style: string | null },
  photo: { width: number; height: number },
): { input: BetaInput; guessed: ('start' | 'finish')[] } {
  const base = { holds, imageWidth: photo.width, imageHeight: photo.height, wallStyle: confirmed.wall_style };
  const guess = guessEndpoints(base);
  const startIds = confirmed.start_hold_ids.length ? confirmed.start_hold_ids : guess.startIds;
  const finishIds = confirmed.finish_hold_ids.length ? confirmed.finish_hold_ids : guess.finishIds;
  const guessed = [!confirmed.start_hold_ids.length && ('start' as const), !confirmed.finish_hold_ids.length && ('finish' as const)].filter(
    (item): item is 'start' | 'finish' => Boolean(item),
  );
  return { input: { ...base, startIds, finishIds }, guessed };
}
