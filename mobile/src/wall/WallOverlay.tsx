// Outlines, dimming and S/F badges drawn over the photo in image pixels (DESIGN.md "Pick a problem":
// a selected hold gets a white outline with a black outer stroke; unrelated areas are dimmed while the
// source colours are kept; holds are never recoloured). Ported from vision/web/js/wall-view.js.
import { memo, type ReactNode } from 'react';
import Svg, { Circle, Defs, G, Mask, Polygon, Rect, Text as SvgText } from 'react-native-svg';

import { colors } from '@/theme/tokens';

import { clamp, holdOutline, type OutlineHold, pointsAttribute } from './geometry';

export interface Badge {
  holdId: string;
  text: string;
  /** Shift right by this many badge widths, for a hold that is both start and finish. */
  offset?: number;
  /** Pink is for the current marker only (DESIGN.md: pink belongs to actions and current step markers). */
  tone?: 'black' | 'pink';
}

export interface WallScene {
  holds: readonly OutlineHold[];
  /** Everything else is dimmed. */
  focusIds?: ReadonlySet<string>;
  /** Bold outline: selected holds. */
  strongIds?: ReadonlySet<string>;
  /** Thin outline: candidates you can tap to add. */
  faintIds?: ReadonlySet<string>;
  /** Dashed: uncertain holds. */
  dashedIds?: ReadonlySet<string>;
  badges?: readonly Badge[];
  /** Only these respond to taps. All holds when absent. */
  hittableIds?: ReadonlySet<string>;
  /** Extra drawing on top, in image pixels: beta markers and arrows. */
  decoration?: (context: DecorationContext) => ReactNode;
}

export interface DecorationContext {
  /** Image pixels per screen point, so marks keep a constant on-screen size. */
  px: number;
  imageWidth: number;
  imageHeight: number;
  byId: ReadonlyMap<string, OutlineHold>;
}

interface Props {
  scene: WallScene;
  maskId: string;
  /** Size of the drawn photo at zoom 1, in points. */
  width: number;
  height: number;
  imageWidth: number;
  imageHeight: number;
  /** Image pixels per screen point at the current zoom, so strokes keep a constant on-screen width. */
  px: number;
}

const EMPTY: ReadonlySet<string> = new Set();

function WallOverlayImpl({ scene, maskId, width, height, imageWidth, imageHeight, px }: Props) {
  const focus = scene.focusIds ?? EMPTY;
  const strong = scene.strongIds ?? EMPTY;
  const faint = scene.faintIds ?? EMPTY;
  const dashed = scene.dashedIds ?? EMPTY;
  const outline = (hold: OutlineHold) => pointsAttribute(holdOutline(hold, imageWidth, imageHeight));
  const byId = new Map(scene.holds.map((hold) => [hold.id, hold]));
  const focused = scene.holds.filter((hold) => focus.has(hold.id));
  const radius = 11 * px;

  const drawOutline = (hold: OutlineHold, kind: 'strong' | 'faint') => {
    const points = outline(hold);
    const bold = kind === 'strong';
    return (
      <G key={`${kind}-${hold.id}`}>
        <Polygon points={points} fill="none" stroke="#000" strokeWidth={(bold ? 5 : 2.6) * px} strokeLinejoin="round" opacity={bold ? 1 : 0.6} />
        <Polygon
          points={points}
          fill="none"
          stroke="#fff"
          strokeWidth={(bold ? 2.2 : 1.2) * px}
          strokeLinejoin="round"
          opacity={bold ? 1 : 0.85}
          strokeDasharray={dashed.has(hold.id) ? [5 * px, 4 * px] : undefined}
        />
      </G>
    );
  };

  return (
    <Svg width={width} height={height} viewBox={`0 0 ${imageWidth} ${imageHeight}`} preserveAspectRatio="none" style={{ position: 'absolute', left: 0, top: 0 }}>
      {focused.length ? (
        <>
          <Defs>
            <Mask id={maskId} maskUnits="userSpaceOnUse" x={0} y={0} width={imageWidth} height={imageHeight}>
              <Rect x={0} y={0} width={imageWidth} height={imageHeight} fill="#fff" />
              {focused.map((hold) => (
                <Polygon key={hold.id} points={outline(hold)} fill="#000" stroke="#000" strokeWidth={10 * px} strokeLinejoin="round" />
              ))}
            </Mask>
          </Defs>
          <Rect x={0} y={0} width={imageWidth} height={imageHeight} fill="#000" opacity={0.58} mask={`url(#${maskId})`} />
        </>
      ) : null}
      {scene.holds.filter((hold) => faint.has(hold.id) && !strong.has(hold.id)).map((hold) => drawOutline(hold, 'faint'))}
      {scene.holds.filter((hold) => strong.has(hold.id)).map((hold) => drawOutline(hold, 'strong'))}
      {(scene.badges ?? []).map((badge) => {
        const hold = byId.get(badge.holdId);
        if (!hold) return null;
        const offset = badge.offset ?? 0;
        // Above and left of the hold, so the badge never covers the grip.
        const cx = clamp(hold.bbox.x * imageWidth - radius * 0.4 + offset * radius * 2.3, radius, imageWidth - radius);
        const cy = clamp(hold.bbox.y * imageHeight - radius * 0.4, radius, imageHeight - radius);
        const wide = badge.text.length > 1;
        const fill = badge.tone === 'pink' ? colors.commit : '#000';
        return (
          <G key={`badge-${badge.holdId}-${badge.text}`}>
            {wide ? (
              <>
                <Rect x={cx - radius * 1.6 - 1.5 * px} y={cy - radius - 1.5 * px} width={radius * 3.2 + 3 * px} height={radius * 2 + 3 * px} rx={radius + 1.5 * px} fill="#fff" />
                <Rect x={cx - radius * 1.6} y={cy - radius} width={radius * 3.2} height={radius * 2} rx={radius} fill={fill} />
              </>
            ) : (
              <>
                <Circle cx={cx} cy={cy} r={radius + 1.5 * px} fill="#fff" />
                <Circle cx={cx} cy={cy} r={radius} fill={fill} />
              </>
            )}
            <SvgText x={cx} y={cy + 4.2 * px} fontSize={12 * px} fontWeight="bold" fill="#fff" textAnchor="middle">
              {badge.text}
            </SvgText>
          </G>
        );
      })}
      {scene.decoration?.({ px, imageWidth, imageHeight, byId })}
    </Svg>
  );
}

export const WallOverlay = memo(WallOverlayImpl);
