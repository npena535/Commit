// Suggested beta for a confirmed problem: which hand or foot moves to which hold, in order.
//
// A deterministic search over the climber's confirmed holds (PRD "Milestone 2"). It proposes
// contacts only. It cannot see grip shape, wall angle or friction, and a photo has no scale, so
// distances are relative estimates and every plan is a hypothesis for the climber to test.
// Pure functions without DOM access, so this file can move to TypeScript in the Expo app as is.

export const LIMBS = ["LH", "RH", "LF", "RF"];
export const LIMB_NAMES = { LH: "left hand", RH: "right hand", LF: "left foot", RF: "right foot" };

/** Reach scaling for "Another option" style preferences. Average is a climber of about 1.7 m. */
export const REACH = { shorter: 0.88, average: 1, taller: 1.1 };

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
const MAX_EXPANSIONS = 60000;
const MAX_HOLDS = 40; // more than this is almost always several problems merged together
const TIME_BUDGET_MS = 1500; // keep the phone responsive; give up rather than freeze

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const capitalise = (text) => text[0].toUpperCase() + text.slice(1);

function median(values) {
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
export function estimatePixelsPerMetre(points) {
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

class Heap {
  constructor() {
    this.items = [];
  }
  get size() {
    return this.items.length;
  }
  static less(a, b) {
    return a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
  }
  push(item) {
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
  pop() {
    const items = this.items;
    const top = items[0];
    const last = items.pop();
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

const keyOf = (state) => `${state.LH}|${state.RH}|${state.LF ?? "-"}|${state.RF ?? "-"}`;

function failure(reason) {
  return { ok: false, reason, start: null, steps: [], notes: [] };
}

/**
 * Plan a sequence of contacts from the start to the finish.
 *
 * @param {object} input
 * @param {Array<{id: string, center: {x: number, y: number}, bbox: {width: number, height: number}, is_volume?: boolean}>} input.holds
 *   the confirmed holds only, in fractions of the upright photo
 * @param {number} input.imageWidth upright photo width in pixels
 * @param {number} input.imageHeight upright photo height in pixels
 * @param {string[]} input.startIds one hold (both hands) or two (split start)
 * @param {string[]} input.finishIds one hold (match) or two
 * @param {string|null} [input.wallStyle]
 * @param {object} [options]
 * @param {"shorter"|"average"|"taller"} [options.reach]
 * @param {Array<object>} [options.avoid] earlier plans; their moves cost more, giving another option
 * @param {number} [options.pixelsPerMetre] override the scale estimate (tests, or a calibrated photo)
 */
export function planBeta(input, options = {}) {
  const { holds = [], imageWidth, imageHeight, startIds = [], finishIds = [], wallStyle = null } = input;
  if (!holds.length) return failure("There are no confirmed holds to plan with.");
  if (holds.length > MAX_HOLDS) {
    return failure(`This problem has ${holds.length} holds, which usually means several problems are merged. Mark the start and finish in Edit holds to narrow it down.`);
  }
  if (!(imageWidth > 0 && imageHeight > 0)) return failure("The photo size is missing.");
  const ordered = [...holds].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const known = new Set(ordered.map((hold) => hold.id));
  const starts = [...new Set(startIds)].filter((id) => known.has(id)).slice(0, 2);
  const finishes = [...new Set(finishIds)].filter((id) => known.has(id)).slice(0, 2);
  if (!starts.length) return failure("Mark the start hold first.");
  if (!finishes.length) return failure("Mark the finish hold first.");

  // Image pixels with y pointing up, then metres.
  const raw = ordered.map((hold) => ({
    id: hold.id,
    x: hold.center.x * imageWidth,
    y: -hold.center.y * imageHeight,
    size: Math.max(hold.bbox.width * imageWidth, hold.bbox.height * imageHeight),
    volume: Boolean(hold.is_volume),
  }));
  const sizing = raw.filter((point) => !point.volume);
  const pixelsPerMetre = options.pixelsPerMetre || estimatePixelsPerMetre(sizing.length ? sizing : raw);
  const P = new Map(raw.map((point) => [point.id, { ...point, x: point.x / pixelsPerMetre, y: point.y / pixelsPerMetre }]));
  const ids = ordered.map((hold) => hold.id);
  const factor = REACH[options.reach] ?? 1;
  const L = Object.fromEntries(Object.entries(LIMITS).map(([key, value]) => [key, key === "footBelow" ? value : value * factor]));
  const finishSet = new Set(finishes);
  const finishPoints = finishes.map((id) => P.get(id));
  const avoid = new Set((options.avoid || []).flatMap((plan) => (plan.steps || []).filter((step) => step.limb).map((step) => `${step.limb}>${step.to}`)));

  // ----- start position
  const startPoints = starts.map((id) => P.get(id)).sort((a, b) => a.x - b.x);
  const start = { LH: startPoints[0].id, RH: startPoints[startPoints.length - 1].id, LF: null, RF: null };
  const handsLow = Math.min(...startPoints.map((point) => point.y));
  const handsMid = startPoints.reduce((sum, point) => sum + point.x, 0) / startPoints.length;
  const footOptions = ids
    .filter((id) => !starts.includes(id) && !finishSet.has(id))
    .map((id) => P.get(id))
    .filter((point) => point.y <= handsLow - 0.35 && point.y >= handsLow - L.stretchEasy && Math.abs(point.x - handsMid) <= 0.9 * factor);
  let bestFeet = null;
  for (const a of footOptions) {
    for (const b of footOptions) {
      if (a === b || a.x > b.x || dist(a, b) > L.footSpan) continue;
      const cost =
        Math.abs((a.y + b.y) / 2 - (handsLow - 1.0)) + 0.6 * Math.abs(Math.abs(b.x - a.x) - 0.45) + 0.4 * Math.abs((a.x + b.x) / 2 - handsMid);
      if (!bestFeet || cost < bestFeet.cost) bestFeet = { cost, LF: a.id, RF: b.id };
    }
  }
  if (bestFeet) {
    start.LF = bestFeet.LF;
    start.RF = bestFeet.RF;
  } else if (footOptions.length) {
    const single = [...footOptions].sort((a, b) => Math.abs(a.y - (handsLow - 1.0)) - Math.abs(b.y - (handsLow - 1.0)))[0];
    start[single.x < handsMid ? "LF" : "RF"] = single.id;
  }

  // ----- search
  const valid = (state) => {
    const lh = P.get(state.LH);
    const rh = P.get(state.RH);
    if (dist(lh, rh) > L.handSpan) return false;
    const lowHand = Math.min(lh.y, rh.y);
    const highHand = Math.max(lh.y, rh.y);
    for (const foot of [state.LF, state.RF]) {
      if (foot == null) continue;
      if (foot === state.LH || foot === state.RH) return false;
      const point = P.get(foot);
      if (point.y > lowHand - L.footBelow) return false;
      if (highHand - point.y > L.stretch) return false;
      if (dist(point, lh) > L.handFoot || dist(point, rh) > L.handFoot) return false;
    }
    if (state.LF != null && state.RF != null && dist(P.get(state.LF), P.get(state.RF)) > L.footSpan) return false;
    return true;
  };

  const strain = (state) => {
    const lh = P.get(state.LH);
    const rh = P.get(state.RH);
    let cost = 0;
    const span = dist(lh, rh);
    if (span > L.handSpanEasy) cost += 2 * (span - L.handSpanEasy);
    if (lh.x > rh.x + 0.1) cost += 1.5; // crossed hands
    const feet = [state.LF, state.RF].filter((foot) => foot != null).map((foot) => P.get(foot));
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

  const moveCost = (state, next, limb) => {
    const isHand = limb[1] === "H";
    const from = state[limb] == null ? null : P.get(state[limb]);
    const to = P.get(next[limb]);
    const moved = from ? dist(from, to) : 0;
    let cost = 1 + 0.4 * moved;
    if (isHand) {
      if (moved > L.handMove) return Infinity;
      if (moved > L.handMoveEasy) cost += 3 * (moved - L.handMoveEasy); // two normal moves beat one big lunge
      const drop = from.y - to.y;
      if (drop > 0.2) cost += 1 + 2 * drop;
      if (to.volume) cost += 1;
      const other = limb === "LH" ? next.RH : next.LH;
      if (other === next[limb] && !finishSet.has(next[limb])) cost += 1.5; // matching mid-problem
    } else if (from && from.y - to.y > 0.1) {
      cost += 0.6 + (from.y - to.y);
    }
    if (avoid.has(`${limb}>${next[limb]}`)) cost += 1.2;
    return cost + strain(next);
  };

  const isGoal = (state) =>
    finishes.length === 1 ? state.LH === finishes[0] && state.RH === finishes[0] : finishSet.has(state.LH) && finishSet.has(state.RH) && state.LH !== state.RH;

  const heuristic = (state) => {
    let total = 0;
    for (const hand of ["LH", "RH"]) {
      const point = P.get(state[hand]);
      const gap = Math.min(...finishPoints.map((finish) => dist(point, finish)));
      if (gap > 1e-9) total += Math.ceil(gap / L.handMove) + 0.4 * gap;
    }
    return total;
  };

  const heap = new Heap();
  const best = new Map();
  const parent = new Map();
  const startKey = keyOf(start);
  best.set(startKey, 0);
  parent.set(startKey, null);
  let sequence = 0;
  heap.push([heuristic(start), sequence++, 0, start]);
  let goal = null;
  let expansions = 0;
  let outOfTime = false;
  const deadline = Date.now() + (options.timeBudgetMs ?? TIME_BUDGET_MS);
  while (heap.size) {
    const [, , cost, state] = heap.pop();
    const key = keyOf(state);
    if (cost > best.get(key) + 1e-9) continue;
    if (isGoal(state)) {
      goal = state;
      break;
    }
    if (++expansions > MAX_EXPANSIONS || (expansions % 512 === 0 && Date.now() > deadline)) {
      outOfTime = true;
      break;
    }
    for (const limb of LIMBS) {
      const isHand = limb[1] === "H";
      for (const id of ids) {
        if (state[limb] === id) continue;
        if (isHand && (id === state.LF || id === state.RF)) continue;
        if (!isHand && (finishSet.has(id) || id === state.LH || id === state.RH)) continue;
        const next = { ...state, [limb]: id };
        if (!valid(next)) continue;
        const step = moveCost(state, next, limb);
        if (!Number.isFinite(step)) continue;
        const total = cost + step;
        const nextKey = keyOf(next);
        if (best.has(nextKey) && best.get(nextKey) <= total + 1e-9) continue;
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

  const states = [goal];
  for (let link = parent.get(keyOf(goal)); link; link = parent.get(link.key)) states.unshift(link.state);
  const context = { P, L, finishSet, finishes, starts, wallStyle };
  const steps = [describeStart(states[0], context)];
  for (let index = 1; index < states.length; index += 1) {
    const before = states[index - 1];
    const after = states[index];
    const limb = LIMBS.find((name) => before[name] !== after[name]);
    steps.push(describeMove(index, limb, before, after, context, index === states.length - 1));
  }
  const notes = ["Suggested from hold positions only. It can't see hold shape, wall angle or friction."];
  if (!options.pixelsPerMetre) notes.push("Distances are estimated from hold size and spacing, not measured.");
  return { ok: true, reason: null, start: states[0], steps, notes, pixelsPerMetre };
}

/**
 * Start and finish when the climber hasn't marked them: the finish is the highest hold; the start
 * is the lowest hold with room for feet below it (about 0.7 m), otherwise simply the lowest hold.
 */
export function guessEndpoints({ holds = [], imageWidth, imageHeight }) {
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
  const start = byHeight.find((point) => point.y - lowest.y >= 0.7 * metre && point !== finish) || lowest;
  return { startIds: [start.id], finishIds: [finish.id] };
}

/** True when two plans make the same moves in the same order. */
export function samePlan(a, b) {
  if (!a?.ok || !b?.ok || a.steps.length !== b.steps.length) return false;
  return a.steps.every((step, index) => keyOf(step.state) === keyOf(b.steps[index].state));
}

// ----- words

/** "up and right" for a vector in metres with y pointing up. */
export function direction(dx, dy) {
  if (Math.hypot(dx, dy) < 0.05) return "in place";
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  const sectors = ["right", "up and right", "up", "up and left", "left", "down and left", "down", "down and right"];
  return sectors[Math.round(((angle + 360) % 360) / 45) % 8];
}

function relativeSide(point, reference) {
  const dx = point.x - reference.x;
  if (Math.abs(dx) < 0.12) return "";
  return dx < 0 ? " and left" : " and right";
}

function describeStart(state, { P, starts, wallStyle }) {
  const hands =
    starts.length === 1 || state.LH === state.RH
      ? "Both hands on the start hold."
      : "Left hand on the left start hold, right hand on the right one.";
  const handsLow = Math.min(P.get(state.LH).y, P.get(state.RH).y);
  const handsMid = { x: (P.get(state.LH).x + P.get(state.RH).x) / 2, y: handsLow };
  const footText = (name, id) => `${capitalise(LIMB_NAMES[name])} on the hold below${relativeSide(P.get(id), handsMid)}.`;
  let feet;
  if (state.LF && state.RF) feet = `${footText("LF", state.LF)} ${footText("RF", state.RF)}`;
  else if (state.LF || state.RF) {
    const name = state.LF ? "LF" : "RF";
    feet = `${footText(name, state[name])} Smear your other foot on the wall.`;
  } else feet = "No confirmed footholds below the start: smear your feet on the wall.";
  let cue = null;
  if (wallStyle === "overhang" || wallStyle === "roof") cue = "Steep wall: keep your toes pressing into the holds so your feet stay on.";
  else if (wallStyle === "slab") cue = "Slab: keep your weight over your feet and trust them.";
  return {
    index: 0,
    limb: null,
    from: null,
    to: null,
    state,
    title: "Start position",
    text: `${hands} ${feet}`,
    purpose: "Get settled before the first move.",
    cue,
  };
}

function describeMove(index, limb, before, after, { P, finishSet, finishes }, last) {
  const isHand = limb[1] === "H";
  const name = LIMB_NAMES[limb];
  const otherHand = limb === "LH" ? "right hand" : "left hand";
  const fromPoint = before[limb] == null ? null : P.get(before[limb]);
  const toPoint = P.get(after[limb]);
  const moved = fromPoint ? dist(fromPoint, toPoint) : 0;
  const dx = fromPoint ? toPoint.x - fromPoint.x : 0;
  const dy = fromPoint ? toPoint.y - fromPoint.y : 0;
  const way = fromPoint ? direction(dx, dy) : "onto a hold";
  let size = "";
  if (isHand && moved > 1.0) size = ", a long reach";
  else if (moved > 0 && moved < 0.35) size = ", a short move";

  const otherId = limb === "LH" ? after.RH : limb === "RH" ? after.LH : null;
  const matching = isHand && otherId === after[limb];
  const toFinish = isHand && finishSet.has(after[limb]);
  let text = `${capitalise(name)} ${way}${size}.`;
  if (matching) text = `Match: ${name} onto the same hold as your ${otherHand}.`;
  if (!fromPoint) text = `Place your ${name} on the marked hold.`;

  let purpose;
  if (last && finishes.length === 1) purpose = "Finish: both hands on the top hold, in control.";
  else if (last) purpose = "Finish: both hands on the finish holds, in control.";
  else if (toFinish) purpose = "Reach the finish hold.";
  else if (matching) purpose = `Frees your ${otherHand} for the next hold.`;
  else if (!isHand && dy > 0.15) purpose = "Brings your feet up so the next reach is shorter.";
  else if (!isHand) purpose = "Moves your weight under the next reach.";
  else if (isHand && P.get(after.LH).x > P.get(after.RH).x + 0.1) purpose = `Cross over your ${otherHand} to keep it on for the next move.`;
  else if (isHand && dy > 0.15) purpose = `Gains height while your ${otherHand} holds you on.`;
  else if (isHand && dy < -0.2) purpose = "Repositions lower for a better angle on the next move.";
  else purpose = "Moves you along towards the finish.";

  let cue = null;
  const feet = [after.LF, after.RF].filter((foot) => foot != null).map((foot) => P.get(foot));
  if (isHand && moved > 0.9) {
    cue = "If it feels too far, bring a foot higher first and stand up into the reach.";
  } else if (isHand && feet.length && Math.abs(dx) > 0.3) {
    const feetMid = feet.reduce((sum, foot) => sum + foot.x, 0) / feet.length;
    const reachingAway = (dx > 0 && toPoint.x > feetMid + 0.4) || (dx < 0 && toPoint.x < feetMid - 0.4);
    if (reachingAway) {
      const hip = dx > 0 ? "left" : "right";
      cue = `If your body swings out, turn your ${hip} hip into the wall as you reach.`;
    }
  } else if (!isHand && feet.length) {
    const lowHand = Math.min(P.get(after.LH).y, P.get(after.RH).y);
    if (lowHand - toPoint.y < 0.6) cue = "High step: get your hips over that foot before you stand up.";
  }
  if (last && !cue) cue = "Hold the finish with both hands until you're in control.";

  return {
    index,
    limb,
    from: before[limb],
    to: after[limb],
    state: after,
    title: capitalise(name),
    text,
    purpose,
    cue,
  };
}
