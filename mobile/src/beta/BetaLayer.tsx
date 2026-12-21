// One move of a beta drawn over the photo (DESIGN.md "Beta"): a marker for each hand and foot, one
// high-contrast arrow for the moving limb and a pink numbered badge with a black and white boundary,
// offset so it never covers the grip. Ported from drawBetaStep in vision/web/app.js. The moving
// marker slides along the arrow unless Reduce Motion is on.
import { useEffect } from 'react';
import Animated, { Easing, useAnimatedProps, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { Circle, G, Line, Polygon, Text as SvgText } from 'react-native-svg';

import { colors } from '@/theme/tokens';
import type { DecorationContext } from '@/wall/WallOverlay';

import { type BodyState, type BetaStep, type Limb, LIMBS } from './planner';

const AnimatedCircle = Animated.createAnimatedComponent(Circle);
const AnimatedLine = Animated.createAnimatedComponent(Line);
const AnimatedPolygon = Animated.createAnimatedComponent(Polygon);
const AnimatedText = Animated.createAnimatedComponent(SvgText);

/** Markers sit just off the hold, hands above and feet below, so the hold itself stays visible. */
const OUTWARD: Record<Limb, [number, number]> = { LH: [-0.72, -0.69], RH: [0.72, -0.69], LF: [-0.72, 0.69], RF: [0.72, 0.69] };

interface Spot {
  x: number;
  y: number;
}

export interface BetaLayerProps extends DecorationContext {
  step: BetaStep;
  /** Body position before this move; null for the start. */
  previous: BodyState | null;
  /** Shown in the pink badge. */
  number: number;
  /** Slide the moving marker in, e.g. after Next. */
  animate: boolean;
}

export function BetaLayer({ step, previous, number, animate, px, imageWidth, imageHeight, byId }: BetaLayerProps) {
  const reduceMotion = useReducedMotion();
  const progress = useSharedValue(1);
  const moving = step.limb;
  const handR = 12 * px;
  const footR = 10.5 * px;

  useEffect(() => {
    if (animate && moving && !reduceMotion) {
      progress.set(0);
      progress.set(withTiming(1, { duration: 650, easing: Easing.out(Easing.cubic) }));
    } else {
      progress.set(1);
    }
  }, [animate, moving, reduceMotion, step, progress]);

  const spot = (limb: Limb, id: string | null, extra = 0): Spot | null => {
    const hold = id ? byId.get(id) : undefined;
    if (!hold) return null;
    const half = Math.max(hold.bbox.width * imageWidth, hold.bbox.height * imageHeight) / 2;
    const r = limb[1] === 'H' ? handR : footR;
    const distance = half * 0.8 + r * 0.55 + extra;
    const [dx, dy] = OUTWARD[limb];
    return { x: hold.center.x * imageWidth + dx * distance, y: hold.center.y * imageHeight + dy * distance };
  };

  const target = moving ? spot(moving, step.to) : null;
  const from = moving && previous ? spot(moving, previous[moving]) : null;

  // Arrow geometry, computed once; the animated props only scale along it.
  let arrow: { x1: number; y1: number; ux: number; uy: number; startGap: number; span: number } | null = null;
  if (moving && target && from) {
    const dx = target.x - from.x;
    const dy = target.y - from.y;
    const length = Math.hypot(dx, dy) || 1;
    const startGap = handR * 1.1;
    const endGap = handR * 1.6;
    if (length > startGap + endGap + 6 * px) {
      arrow = { x1: from.x + (dx / length) * startGap, y1: from.y + (dy / length) * startGap, ux: dx / length, uy: dy / length, startGap, span: length - startGap - endGap };
    }
  }
  const head = 9 * px;

  const lineProps = useAnimatedProps(() => {
    if (!arrow) return { x2: 0, y2: 0 };
    const reach = arrow.span * Math.max(0.15, progress.get());
    return { x2: arrow.x1 + arrow.ux * reach, y2: arrow.y1 + arrow.uy * reach };
  });
  const headProps = useAnimatedProps(() => {
    if (!arrow) return { points: '0,0 0,0 0,0' };
    const reach = arrow.span * Math.max(0.15, progress.get());
    const x2 = arrow.x1 + arrow.ux * reach;
    const y2 = arrow.y1 + arrow.uy * reach;
    const tip = `${x2 + arrow.ux * head},${y2 + arrow.uy * head}`;
    const left = `${x2 - arrow.uy * head * 0.75},${y2 + arrow.ux * head * 0.75}`;
    const right = `${x2 + arrow.uy * head * 0.75},${y2 - arrow.ux * head * 0.75}`;
    return { points: `${tip} ${left} ${right}` };
  });
  const markerProps = useAnimatedProps(() => {
    if (!target) return { cx: 0, cy: 0 };
    if (!from) return { cx: target.x, cy: target.y };
    const t = progress.get();
    return { cx: from.x + (target.x - from.x) * t, cy: from.y + (target.y - from.y) * t };
  });
  const labelProps = useAnimatedProps(() => {
    if (!target) return { x: 0, y: 0 };
    const t = from ? progress.get() : 1;
    const x = from ? from.x + (target.x - from.x) * t : target.x;
    const y = from ? from.y + (target.y - from.y) * t : target.y;
    return { x, y: y + 3.4 * px };
  });

  const still = LIMBS.filter((limb) => limb !== moving)
    .map((limb) => ({ limb, point: spot(limb, step.state[limb]) }))
    .filter((item): item is { limb: Limb; point: Spot } => item.point !== null);

  // Pink numbered badge beyond the moving marker, away from the hold.
  const out = moving ? spot(moving, step.to, handR * 2.3) : null;
  const badge = out ? { x: Math.min(Math.max(out.x, 14 * px), imageWidth - 14 * px), y: Math.min(Math.max(out.y, 14 * px), imageHeight - 14 * px) } : null;

  return (
    <G>
      {arrow ? (
        <>
          <AnimatedLine x1={arrow.x1} y1={arrow.y1} animatedProps={lineProps} stroke="#000" strokeWidth={7 * px} strokeLinecap="round" />
          <AnimatedPolygon animatedProps={headProps} fill="#000" stroke="#000" strokeWidth={4 * px} strokeLinejoin="round" />
          <AnimatedLine x1={arrow.x1} y1={arrow.y1} animatedProps={lineProps} stroke="#fff" strokeWidth={3.5 * px} strokeLinecap="round" />
          <AnimatedPolygon animatedProps={headProps} fill="#fff" />
        </>
      ) : null}
      {still.map(({ limb, point }) => (
        <Marker key={limb} limb={limb} x={point.x} y={point.y} px={px} />
      ))}
      {moving && target ? (
        <G>
          <AnimatedCircle animatedProps={markerProps} r={handR + 2.5 * px} fill="#000" />
          <AnimatedCircle animatedProps={markerProps} r={handR + 1 * px} fill="#fff" />
          <AnimatedCircle animatedProps={markerProps} r={moving[1] === 'H' ? handR : footR} fill={colors.commit} />
          <AnimatedText animatedProps={labelProps} fontSize={9.5 * px} fontWeight="bold" fill="#fff" textAnchor="middle">
            {moving}
          </AnimatedText>
        </G>
      ) : null}
      {badge ? (
        <G>
          <Circle cx={badge.x} cy={badge.y} r={12.5 * px} fill="#000" />
          <Circle cx={badge.x} cy={badge.y} r={11 * px} fill="#fff" />
          <Circle cx={badge.x} cy={badge.y} r={9.5 * px} fill={colors.commit} />
          <SvgText x={badge.x} y={badge.y + 4 * px} fontSize={11.5 * px} fontWeight="bold" fill="#fff" textAnchor="middle">
            {String(number)}
          </SvgText>
        </G>
      ) : null}
    </G>
  );
}

/** A resting hand (white) or foot (black), labelled LH, RH, LF or RF. */
function Marker({ limb, x, y, px }: { limb: Limb; x: number; y: number; px: number }) {
  const hand = limb[1] === 'H';
  const r = (hand ? 12 : 10.5) * px;
  return (
    <G>
      <Circle cx={x} cy={y} r={r + 2.5 * px} fill={hand ? '#000' : '#fff'} />
      <Circle cx={x} cy={y} r={r + 1 * px} fill={hand ? '#fff' : '#000'} />
      <Circle cx={x} cy={y} r={r} fill={hand ? '#fff' : '#000'} />
      <SvgText x={x} y={y + 3.4 * px} fontSize={9.5 * px} fontWeight="bold" fill={hand ? '#000' : '#fff'} textAnchor="middle">
        {limb}
      </SvgText>
    </G>
  );
}
