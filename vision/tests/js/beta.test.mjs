// Tests for the beta planner (vision/web/js/beta.js). Run: node --test vision/tests/js
// pytest runs them too (vision/tests/test_web_js.py) when Node.js is installed.
import assert from "node:assert/strict";
import { test } from "node:test";

import { direction, estimatePixelsPerMetre, guessEndpoints, LIMBS, planBeta, samePlan } from "../../web/js/beta.js";

// A 1000x2000 px photo at 250 px per metre: a 4 m by 8 m wall. Holds are given in metres from the
// bottom-left corner (y up) and converted to the photo fractions the app stores.
const W = 1000;
const H = 2000;
const PPM = 250;
function hold(id, xm, ym, { size = 0.12, volume = false } = {}) {
  const cx = (xm * PPM) / W;
  const cy = 1 - (ym * PPM) / H;
  const w = (size * PPM) / W;
  const h = (size * PPM) / H;
  return { id, center: { x: cx, y: cy }, bbox: { x: cx - w / 2, y: cy - h / 2, width: w, height: h }, is_volume: volume };
}
const input = (holds, startIds, finishIds, extra = {}) => ({ holds, imageWidth: W, imageHeight: H, startIds, finishIds, ...extra });

// A typical vertical problem: start at chest height, footholds below, holds zig-zagging to a top hold.
const ladder = [
  hold("f1", 1.7, 0.3),
  hold("f2", 2.2, 0.35),
  hold("f3", 1.8, 0.85),
  hold("f4", 2.3, 0.9),
  hold("s", 2.0, 1.4),
  hold("a", 1.6, 1.95),
  hold("b", 2.35, 2.45),
  hold("c", 1.75, 2.95),
  hold("d", 2.3, 3.45),
  hold("top", 2.0, 3.95),
];

function checkPlan(plan, holds, startIds, finishIds) {
  assert.equal(plan.ok, true, plan.reason);
  const ids = new Set(holds.map((h) => h.id));
  const [first] = plan.steps;
  assert.equal(first.index, 0);
  assert.equal(first.limb, null);
  // Starts with the hands on the start hold(s)...
  assert.ok(startIds.includes(first.state.LH) && startIds.includes(first.state.RH));
  // ...ends with both hands on the finish...
  const last = plan.steps.at(-1).state;
  assert.ok(finishIds.includes(last.LH) && finishIds.includes(last.RH));
  for (let i = 1; i < plan.steps.length; i += 1) {
    const before = plan.steps[i - 1].state;
    const step = plan.steps[i];
    // ...each move changes exactly one limb, the one it names...
    const changed = LIMBS.filter((limb) => before[limb] !== step.state[limb]);
    assert.deepEqual(changed, [step.limb]);
    assert.equal(step.to, step.state[step.limb]);
    assert.ok(step.text && step.purpose, "every move explains itself");
  }
  // ...and every contact is a confirmed hold (PRD: zero references to absent holds).
  for (const step of plan.steps) {
    for (const limb of LIMBS) {
      const id = step.state[limb];
      if (id != null) assert.ok(ids.has(id), `${id} is not a confirmed hold`);
    }
  }
}

test("plans a vertical problem from start to a matched finish", () => {
  const plan = planBeta(input(ladder, ["s"], ["top"]), { pixelsPerMetre: PPM });
  checkPlan(plan, ladder, ["s"], ["top"]);
  assert.deepEqual([plan.steps[0].state.LF, plan.steps[0].state.RF], ["f1", "f2"], "starts with feet on the holds below");
  const moves = plan.steps.slice(1);
  assert.ok(moves.some((step) => step.limb === "LF" || step.limb === "RF"), "moves the feet up as well");
  const handMoves = moves.filter((s) => s.limb[1] === "H");
  assert.ok(handMoves.length >= 4, "climbs through the holds instead of jumping to the top");
  assert.ok(moves.filter((s) => s.limb[1] === "F").every((s) => !["top"].includes(s.to)), "never stands on the finish");
  assert.match(plan.steps.at(-1).purpose, /Finish/);
});

test("is deterministic", () => {
  const a = planBeta(input(ladder, ["s"], ["top"]), { pixelsPerMetre: PPM });
  const b = planBeta(input([...ladder].reverse(), ["s"], ["top"]), { pixelsPerMetre: PPM });
  assert.ok(samePlan(a, b));
  assert.deepEqual(
    a.steps.map((s) => s.text),
    b.steps.map((s) => s.text),
  );
});

test("a split start puts each hand on its own hold, left on the left", () => {
  const holds = [hold("f1", 1.6, 0.3), hold("f2", 2.3, 0.3), hold("sl", 1.6, 1.4), hold("sr", 2.3, 1.45), hold("m", 2.0, 2.1), hold("top", 2.0, 2.8)];
  const plan = planBeta(input(holds, ["sr", "sl"], ["top"]), { pixelsPerMetre: PPM });
  checkPlan(plan, holds, ["sl", "sr"], ["top"]);
  assert.equal(plan.steps[0].state.LH, "sl");
  assert.equal(plan.steps[0].state.RH, "sr");
});

test("two finish holds end with one hand on each", () => {
  const holds = [hold("f1", 1.7, 0.3), hold("f2", 2.2, 0.3), hold("s", 2.0, 1.4), hold("m", 2.0, 2.0), hold("tl", 1.7, 2.6), hold("tr", 2.3, 2.6)];
  const plan = planBeta(input(holds, ["s"], ["tl", "tr"]), { pixelsPerMetre: PPM });
  checkPlan(plan, holds, ["s"], ["tl", "tr"]);
  const last = plan.steps.at(-1).state;
  assert.notEqual(last.LH, last.RH);
});

test("plans a traverse", () => {
  const holds = [
    hold("f1", 0.4, 0.4),
    hold("f2", 0.9, 0.45),
    hold("f3", 1.5, 0.4),
    hold("f4", 2.1, 0.45),
    hold("f5", 2.7, 0.4),
    hold("s", 0.6, 1.5),
    hold("h1", 1.2, 1.55),
    hold("h2", 1.8, 1.5),
    hold("h3", 2.4, 1.6),
    hold("end", 3.0, 1.55),
  ];
  const plan = planBeta(input(holds, ["s"], ["end"]), { pixelsPerMetre: PPM });
  checkPlan(plan, holds, ["s"], ["end"]);
  assert.ok(plan.steps.some((s) => s.limb && s.limb[1] === "F"), "feet follow along the traverse");
});

test("keeps every hand move within reach", () => {
  const plan = planBeta(input(ladder, ["s"], ["top"]), { pixelsPerMetre: PPM });
  const at = new Map(ladder.map((h) => [h.id, h]));
  for (const step of plan.steps.slice(1)) {
    if (step.limb[1] !== "H" || step.from == null) continue;
    const a = at.get(step.from).center;
    const b = at.get(step.to).center;
    const metres = Math.hypot((a.x - b.x) * W, (a.y - b.y) * H) / PPM;
    assert.ok(metres <= 1.4 + 1e-9, `${step.limb} moves ${metres.toFixed(2)} m`);
  }
});

test("says so when the finish is out of reach instead of inventing a move", () => {
  const holds = [hold("f1", 1.7, 0.3), hold("f2", 2.2, 0.3), hold("s", 2.0, 1.4), hold("top", 2.0, 4.6)];
  const plan = planBeta(input(holds, ["s"], ["top"]), { pixelsPerMetre: PPM });
  assert.equal(plan.ok, false);
  assert.match(plan.reason, /missing/);
  assert.deepEqual(plan.steps, []);
});

test("asks for missing or unknown start and finish holds", () => {
  assert.match(planBeta(input(ladder, [], ["top"])).reason, /start/);
  assert.match(planBeta(input(ladder, ["s"], ["nope"])).reason, /finish/);
  assert.match(planBeta(input([], ["s"], ["top"])).reason, /no confirmed holds/);
});

test("another option avoids the first plan's moves when it can", () => {
  const holds = [...ladder, hold("a2", 2.25, 1.9), hold("c2", 1.65, 2.5)];
  const first = planBeta(input(holds, ["s"], ["top"]), { pixelsPerMetre: PPM });
  const second = planBeta(input(holds, ["s"], ["top"]), { pixelsPerMetre: PPM, avoid: [first] });
  checkPlan(second, holds, ["s"], ["top"]);
  assert.equal(samePlan(first, second), false);
});

test("guesses the finish as the highest hold and leaves room for feet under the start", () => {
  const guess = guessEndpoints({ holds: ladder, imageWidth: W, imageHeight: H });
  assert.deepEqual(guess.finishIds, ["top"]);
  assert.deepEqual(guess.startIds, ["s"]);
});

test("scale estimate from hold size and spacing lands near the true scale", () => {
  const points = ladder.map((h) => ({ x: h.center.x * W, y: h.center.y * H, size: Math.max(h.bbox.width * W, h.bbox.height * H) }));
  const estimate = estimatePixelsPerMetre(points);
  assert.ok(estimate > PPM * 0.6 && estimate < PPM * 1.6, `estimate ${estimate.toFixed(0)} px/m vs ${PPM}`);
});

test("refuses huge merged proposals quickly instead of freezing", () => {
  const many = [];
  for (let i = 0; i < 60; i += 1) many.push(hold(`h${i}`, 0.3 + (i % 10) * 0.35, 0.3 + Math.floor(i / 10) * 0.6));
  const started = Date.now();
  const plan = planBeta(input(many, ["h0"], ["h59"]), { pixelsPerMetre: PPM });
  assert.equal(plan.ok, false);
  assert.match(plan.reason, /merged/);
  assert.ok(Date.now() - started < 200);
});

test("gives up within its time budget", () => {
  const many = [];
  for (let i = 0; i < 40; i += 1) many.push(hold(`h${i}`, 0.3 + (i % 8) * 0.4, 0.3 + Math.floor(i / 8) * 0.45));
  const started = Date.now();
  const plan = planBeta(input(many, ["h9"], ["h38"]), { pixelsPerMetre: PPM, timeBudgetMs: 50 });
  assert.ok(Date.now() - started < 1500);
  if (!plan.ok) assert.match(plan.reason, /too many holds|missing/);
});

test("direction words", () => {
  assert.equal(direction(0, 1), "up");
  assert.equal(direction(1, 1), "up and right");
  assert.equal(direction(-1, 0), "left");
  assert.equal(direction(0.2, -1), "down");
  assert.equal(direction(0, 0), "in place");
});
