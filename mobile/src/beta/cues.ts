// One cue to test after an attempt (PRD "The first session" step 7; DESIGN.md "Hint"): a short
// instruction, one result the climber can observe, and a plain-language explanation of the technique.
//
// The library is written and reviewed by hand (PRD Milestone 2: "begin with climber-reviewed cues
// triggered by attempt feedback"). Choosing a cue is deterministic: what happened, the wall style and
// the direction of the move that stopped the climber, taken from the planner's suggested sequence.
// A photo can't show hold shape or friction, so cues that depend on them are phrased conditionally.
import { type BetaHold, type BetaPlan, estimatePixelsPerMetre, type Limb } from './planner';

export interface Cue {
  id: string;
  /** Underlined; opens the explanation. */
  technique: string;
  /** "Try a left flag". */
  title: string;
  /** One short instruction. */
  instruction: string;
  /** One observable result, as a question. */
  check: string;
  /** What the technique is, for someone who hasn't heard of it. */
  explanation: string;
}

/** The move after the last hold the climber controlled, in metres (y up), estimated from the photo. */
export interface StuckMove {
  limb: Limb | null;
  fromId: string;
  toId: string;
  dx: number;
  dy: number;
  distance: number;
}

export interface CueContext {
  difficulty: string | null;
  wallStyle: string | null;
  move: StuckMove | null;
}

type Side = 'left' | 'right';
const other = (side: Side): Side => (side === 'left' ? 'right' : 'left');

const EXPLAIN = {
  flag: 'A flag is a leg held out to the side, touching the wall but not standing on a hold. It acts as a counterweight, so your body doesn’t swing open like a door when you let go with one hand.',
  toeHook:
    'A toe hook uses the top of your shoe, behind your toes, against the far side of a hold or edge. Pulling with it keeps your feet and hips from swinging off on steep walls.',
  heelHook:
    'A heel hook puts the back of your heel on a hold at about hip height, then pulls with your hamstring. It takes weight off your arms and holds your hips in to the wall.',
  backstep:
    'A backstep puts the outside edge of your shoe on a hold and turns that hip to the wall. Turning side-on brings your shoulder closer to the wall, so you reach further with the same arm.',
  highStep: 'A high step brings a foot up to a hold near your waist, then you stand up on it. Your legs do the lifting, so the reach starts from higher up.',
  deadpoint:
    'A deadpoint is a controlled dynamic move. You push with your legs and pull your hips in, and grab the next hold at the top of the movement, the moment you stop rising and weigh almost nothing.',
  gaston:
    'A gaston is a side-facing hold you push away from you, thumb down and elbow out, like opening a lift door. It works when your feet push the other way.',
  toes: 'On steep walls your feet stay on when you pull with them, not just stand on them. Curl your toes into the hold and pull it toward you.',
  footwork: 'Precise footwork means looking at the hold until your foot is on its best part, then keeping your weight on it as you move your hands.',
  smear: 'On a slab, friction comes from weight. Keeping your hips away from the wall puts your weight over your feet, so your shoes grip.',
  grip: 'Grip position is where your fingers sit on the hold. The best spot often isn’t the obvious one. Feel around it before you commit your weight.',
  shake: 'A shakeout is a short rest on a good hold: hang on a straight arm, drop the other hand and shake it loose, then swap.',
  straightArms: 'Bent arms tire your forearms quickly. Hanging on straight arms lets your skeleton take the weight while your legs push you up.',
  rest: 'Hard moves need fresh muscles. A few minutes between goes lets your forearms recover, so each try tests the move rather than how tired you are.',
  rehearse: 'Rehearsing means practising one move on its own. Pull on at the hold before it, try the move a few times, then link it into the whole problem.',
  read: 'Reading a problem means planning every hand and foot from the ground before you start, so you don’t have to work it out on the wall.',
  hipsIn: 'Keeping your hips close to the wall puts your weight over your feet instead of hanging off your arms.',
} as const;

const flag = (side: Side, reach: Side): Cue => ({
  id: `flag-${side}`,
  technique: `${side} flag`,
  title: `Try a ${side} flag`,
  instruction: `Extend your ${side} leg out ${side} against the wall before you reach ${reach}.`,
  check: 'Do your hips swing less as you reach?',
  explanation: EXPLAIN.flag,
});

const backstep = (side: Side): Cue => ({
  id: `backstep-${side}`,
  technique: 'backstep',
  title: `Try a ${side} backstep`,
  instruction: `Put the outside edge of your ${side} foot on the hold and turn your ${side} hip to the wall as you reach ${side}.`,
  check: 'Does the next hold come closer without pulling harder?',
  explanation: EXPLAIN.backstep,
});

const CUES = {
  toeHook: {
    id: 'toe-hook',
    technique: 'toe hook',
    title: 'Try a toe hook',
    instruction: 'If there’s an edge beside or above your foot, hook it with the top of your shoe and pull to resist the swing.',
    check: 'Do your feet stay on when your hand lets go?',
    explanation: EXPLAIN.toeHook,
  },
  heelHook: {
    id: 'heel-hook',
    technique: 'heel hook',
    title: 'Try a heel hook',
    instruction: 'If a hold or lip near hip height catches your heel, hook it and pull your hips toward it before you reach.',
    check: 'Can you hold the position with one hand off?',
    explanation: EXPLAIN.heelHook,
  },
  highStep: {
    id: 'high-step',
    technique: 'high step',
    title: 'Bring a foot higher first',
    instruction: 'Step a foot up to a higher hold and stand up on it before you reach.',
    check: 'Is the next hold within reach once you’re standing?',
    explanation: EXPLAIN.highStep,
  },
  deadpoint: {
    id: 'deadpoint',
    technique: 'deadpoint',
    title: 'Try a deadpoint',
    instruction: 'Push with your legs, pull your hips in, and grab the hold at the top of the movement.',
    check: 'Do you catch the hold while you’re still rising, not falling?',
    explanation: EXPLAIN.deadpoint,
  },
  gaston: {
    id: 'gaston',
    technique: 'gaston',
    title: 'Try a gaston',
    instruction: 'If the hold faces sideways, grab it thumb down with your elbow out, and push outward against it.',
    check: 'Does pushing out with your feet let you hold it?',
    explanation: EXPLAIN.gaston,
  },
  pullToes: {
    id: 'pull-toes',
    technique: 'pulling with your toes',
    title: 'Pull with your toes',
    instruction: 'Curl your toes into the foothold and pull it toward you as you reach.',
    check: 'Do your feet stay on through the move?',
    explanation: EXPLAIN.toes,
  },
  watchFeet: {
    id: 'watch-feet',
    technique: 'precise footwork',
    title: 'Watch your feet on',
    instruction: 'Look at each foothold until your foot is on its best part, then keep your weight on it while your hand moves.',
    check: 'Does your foot stay put when you reach?',
    explanation: EXPLAIN.footwork,
  },
  smear: {
    id: 'weight-over-feet',
    technique: 'weight over your feet',
    title: 'Get your weight over your feet',
    instruction: 'Push your hips away from the wall and stand straight over your feet.',
    check: 'Do your shoes grip better with more weight on them?',
    explanation: EXPLAIN.smear,
  },
  grip: {
    id: 'grip-position',
    technique: 'grip position',
    title: 'Find the best part of the hold',
    instruction: 'Chalk up, then feel around the hold for its best spot before you weight it.',
    check: 'Does it feel more secure before you move off it?',
    explanation: EXPLAIN.grip,
  },
  shake: {
    id: 'shake-out',
    technique: 'shakeout',
    title: 'Shake out before the hard move',
    instruction: 'Stop on the biggest hold before it, hang on a straight arm and shake out each hand.',
    check: 'Do you reach the hard move less tired?',
    explanation: EXPLAIN.shake,
  },
  straightArms: {
    id: 'straight-arms',
    technique: 'straight arms',
    title: 'Climb on straight arms',
    instruction: 'Keep your arms straight between moves and push up with your legs.',
    check: 'Do your forearms burn less by the top?',
    explanation: EXPLAIN.straightArms,
  },
  rest: {
    id: 'rest-between',
    technique: 'resting between goes',
    title: 'Rest longer between goes',
    instruction: 'Wait three to five minutes before your next attempt.',
    check: 'Do you get further on a fresh go?',
    explanation: EXPLAIN.rest,
  },
  rehearse: {
    id: 'rehearse-move',
    technique: 'rehearsing',
    title: 'Practise just that move',
    instruction: 'Pull on at the last hold you controlled and try only the next move, a few times.',
    check: 'Can you do the move on its own?',
    explanation: EXPLAIN.rehearse,
  },
  read: {
    id: 'read-from-ground',
    technique: 'reading the problem',
    title: 'Plan it from the ground',
    instruction: 'Before you pull on, point through each hand and foot move up to the hold that stopped you.',
    check: 'Do you know where your feet go before you get there?',
    explanation: EXPLAIN.read,
  },
  hipsIn: {
    id: 'hips-in',
    technique: 'hips in',
    title: 'Keep your hips close',
    instruction: 'Bend your knees and bring your hips in to the wall before you reach.',
    check: 'Does the reach feel lighter on your arms?',
    explanation: EXPLAIN.hipsIn,
  },
} satisfies Record<string, Cue>;

/** Every cue the app can show, for tests and for reviewers. */
export function allCues(): Cue[] {
  const sided = (['left', 'right'] as const).flatMap((side) => [flag(side, other(side)), backstep(side)]);
  return [...sided, ...Object.values(CUES)];
}

export function cueById(id: string): Cue | null {
  return allCues().find((cue) => cue.id === id) ?? null;
}

/**
 * The cues worth testing, best first. Earlier cues for this problem go to the back, and any the
 * climber said didn't help are left out, so "Another idea" gives something new.
 */
export function chooseCues(context: CueContext, history: readonly { cueId: string; feedback: string | null }[] = []): Cue[] {
  const { difficulty, wallStyle, move } = context;
  const steep = wallStyle === 'overhang' || wallStyle === 'roof';
  const sideways = move && Math.abs(move.dx) > 0.25 && Math.abs(move.dx) >= Math.abs(move.dy) * 0.5 ? (move.dx > 0 ? 'right' : 'left') : null;
  const long = Boolean(move && move.distance > 0.9);
  const list: Cue[] = [];

  switch (difficulty) {
    case 'Swung off':
      if (sideways) list.push(flag(other(sideways), sideways));
      if (steep) list.push(CUES.toeHook);
      if (sideways) list.push(backstep(sideways));
      list.push(CUES.hipsIn, CUES.toeHook);
      break;
    case 'Feet cut':
      if (steep) list.push(CUES.pullToes, CUES.toeHook);
      else list.push(CUES.watchFeet);
      if (long) list.push(CUES.highStep);
      list.push(CUES.hipsIn, steep ? CUES.watchFeet : CUES.pullToes);
      break;
    case "Couldn't reach":
      if (sideways) list.push(backstep(sideways));
      list.push(CUES.highStep);
      if (steep) list.push(CUES.heelHook);
      list.push(CUES.deadpoint, CUES.heelHook);
      break;
    case 'Slipped':
      if (wallStyle === 'slab') list.push(CUES.smear, CUES.watchFeet);
      else list.push(CUES.watchFeet, CUES.grip);
      if (sideways) list.push(CUES.gaston);
      list.push(CUES.grip, CUES.gaston);
      break;
    case 'Pumped':
      list.push(CUES.shake, CUES.straightArms, CUES.rest);
      break;
    default:
      list.push(CUES.rehearse, CUES.read);
      if (sideways) list.push(flag(other(sideways), sideways));
      if (long) list.push(CUES.highStep);
      list.push(steep ? CUES.pullToes : CUES.hipsIn);
  }

  const unique = list.filter((cue, index) => list.findIndex((item) => item.id === cue.id) === index);
  const rejected = new Set(history.filter((item) => item.feedback === 'no').map((item) => item.cueId));
  const seen = new Set(history.map((item) => item.cueId));
  const fresh = unique.filter((cue) => !seen.has(cue.id));
  const repeat = unique.filter((cue) => seen.has(cue.id) && !rejected.has(cue.id));
  const result = [...fresh, ...repeat];
  // Never return nothing: fall back to rehearsing the move.
  return result.length ? result : [CUES.rehearse];
}

/**
 * The move after the climber's last controlled hold: from the suggested plan when there is one,
 * otherwise towards the nearest confirmed hold above it.
 */
export function stuckMove(
  lastHoldId: string | null,
  plan: BetaPlan | null,
  holds: readonly BetaHold[],
  photo: { width: number; height: number },
): StuckMove | null {
  if (!lastHoldId) return null;
  const byId = new Map(holds.map((hold) => [hold.id, hold]));
  const from = byId.get(lastHoldId);
  if (!from) return null;
  const metre =
    plan?.ok && plan.pixelsPerMetre
      ? plan.pixelsPerMetre
      : estimatePixelsPerMetre(
          holds.map((hold) => ({ x: hold.center.x * photo.width, y: hold.center.y * photo.height, size: Math.max(hold.bbox.width * photo.width, hold.bbox.height * photo.height) })),
        );
  const vector = (toId: string) => {
    const to = byId.get(toId) as BetaHold;
    const dx = ((to.center.x - from.center.x) * photo.width) / metre;
    const dy = (-(to.center.y - from.center.y) * photo.height) / metre;
    return { dx, dy, distance: Math.hypot(dx, dy) };
  };

  if (plan?.ok) {
    const isHand = (limb: Limb | null) => limb === 'LH' || limb === 'RH';
    let index = plan.steps.findIndex((step) => isHand(step.limb) && step.from === lastHoldId);
    if (index < 0) {
      const holding = plan.steps.findIndex((step) => step.state.LH === lastHoldId || step.state.RH === lastHoldId);
      if (holding >= 0) index = plan.steps.findIndex((step, position) => position > holding && isHand(step.limb));
    }
    const step = index >= 0 ? plan.steps[index] : null;
    if (step?.to) return { limb: step.limb, fromId: lastHoldId, toId: step.to, ...vector(step.to) };
  }

  const above = holds
    .filter((hold) => hold.id !== lastHoldId && hold.center.y < from.center.y)
    .map((hold) => ({ hold, ...vector(hold.id) }))
    .sort((a, b) => a.distance - b.distance)[0];
  if (!above) return null;
  return { limb: above.dx >= 0 ? 'RH' : 'LH', fromId: lastHoldId, toId: above.hold.id, dx: above.dx, dy: above.dy, distance: above.distance };
}
