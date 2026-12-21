// Photo and overlay in one coordinate system (TECH_STACK.md "Photo editor"). The photo is aspect-fit,
// then one transform pans and zooms photo and overlay together on the UI thread. Touches are inverted
// back to fractions of the photo; taps in the margins are ignored. A tap that lands between several
// small holds zooms in around the finger instead of guessing (DESIGN.md "Check": dense clusters).
import { Image } from 'expo-image';
import { useEffect, useId, useState } from 'react';
import { type LayoutChangeEvent, StyleSheet, View, type ViewStyle } from 'react-native';
import {
  GestureDetector,
  useExclusiveGestures,
  useLongPressGesture,
  usePanGesture,
  usePinchGesture,
  useSimultaneousGestures,
  useTapGesture,
} from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { useToast } from '@/ui/Chrome';

import { aspectFit, type Box, crowdedAt, type Fit, hitTest, type OutlineHold, type Point } from './geometry';
import { boxFromDrag, clampTransform, initialTransform, MAX_ZOOM, screenToFraction, transformForBox, type ViewSize, type ViewTransform, zoomAround } from './transform';
import { type WallScene, WallOverlay } from './WallOverlay';

export type { Badge, WallScene } from './WallOverlay';

export interface WallFocus {
  /** Zoom so this box fills the view; null for the whole photo. */
  box: Box | null;
  /** Change it to zoom again, e.g. when the selected problem changes. */
  key: string | number;
  pad?: number;
  maxZoom?: number;
  animate?: boolean;
}

export interface WallViewProps {
  photo: { uri: string; width: number; height: number };
  scene: WallScene;
  focus?: WallFocus;
  /** One finger drags a box instead of panning (two fingers still pan and zoom). */
  drawMode?: boolean;
  onTapHold?: (hold: OutlineHold) => void;
  onTapBlank?: (point: Point) => void;
  onLongPress?: (point: Point, hold: OutlineHold | null) => void;
  onDrawBox?: (box: Box) => void;
  accessibilityLabel: string;
  style?: ViewStyle;
}

/** Taps this close (in points) to a hold's box count as a tap on it. */
const TAP_TOLERANCE = 12;
/** An ambiguous tap zooms in by this much, until the photo is nearly at its closest. */
const CROWDED_ZOOM_STEP = 2.5;
const CROWDED_ZOOM_LIMIT = MAX_ZOOM * 0.75;

export function WallView({ photo, scene, focus, drawMode = false, onTapHold, onTapBlank, onLongPress, onDrawBox, accessibilityLabel, style }: WallViewProps) {
  const maskId = `dim-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const reduceMotion = useReducedMotion();
  const [toast, showToast] = useToast();
  const [view, setView] = useState<ViewSize | null>(null);
  const fit: Fit | null = view ? aspectFit(view.width, view.height, photo.width, photo.height) : null;

  const zoom = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const fitValue = useSharedValue<Fit | null>(null);
  const viewValue = useSharedValue<ViewSize | null>(null);
  const drawing = useSharedValue(false);
  const drawEnabled = useSharedValue(drawMode);
  const dragStart = useSharedValue<Point>({ x: 0, y: 0 });
  const dragEnd = useSharedValue<Point>({ x: 0, y: 0 });

  useEffect(() => {
    drawEnabled.set(drawMode);
  }, [drawMode, drawEnabled]);

  // Fit the photo, then frame the focus box, whenever the view, the photo or the focus changes.
  const focusKey = focus?.key;
  const focusBox = focus?.box ?? null;
  const focusPad = focus?.pad ?? 0.2;
  const focusMaxZoom = focus?.maxZoom ?? 4;
  const focusAnimate = Boolean(focus?.animate) && !reduceMotion;
  const framing = view ? `${view.width}x${view.height}:${photo.width}x${photo.height}:${String(focusKey)}` : null;
  const target: ViewTransform | null = view && fit ? (focusBox ? transformForBox(focusBox, fit, view, focusPad, focusMaxZoom) : initialTransform(fit)) : null;
  // The zoom after the last gesture, for this framing; until then the framing's own zoom.
  const [settled, setSettled] = useState<{ framing: string | null; zoom: number } | null>(null);
  const settledZoom = settled && settled.framing === framing ? settled.zoom : (target?.zoom ?? 1);

  useEffect(() => {
    if (!view || !fit || !target) return;
    fitValue.set(fit);
    viewValue.set(view);
    if (focusAnimate) {
      const timing = { duration: 300 };
      zoom.set(withTiming(target.zoom, timing));
      tx.set(withTiming(target.tx, timing));
      ty.set(withTiming(target.ty, timing));
    } else {
      zoom.set(target.zoom);
      tx.set(target.tx);
      ty.set(target.ty);
    }
    // The focus box is compared by key: callers change the key when the box changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [framing]);

  const settle = (value: number) => setSettled({ framing, zoom: value });

  const pinch = usePinchGesture({
    onUpdate: (event) => {
      'worklet';
      const currentFit = fitValue.get();
      const currentView = viewValue.get();
      if (!currentFit || !currentView) return;
      const next = clampTransform(zoomAround({ zoom: zoom.get(), tx: tx.get(), ty: ty.get() }, event.scaleChange, event.focalX, event.focalY), currentFit, currentView);
      zoom.set(next.zoom);
      tx.set(next.tx);
      ty.set(next.ty);
    },
    onDeactivate: () => {
      'worklet';
      scheduleOnRN(settle, zoom.get());
    },
  });

  const pan = usePanGesture({
    minDistance: 6,
    onActivate: (event) => {
      'worklet';
      drawing.set(drawEnabled.get() && event.numberOfPointers === 1);
      if (drawing.get()) {
        dragStart.set({ x: event.x - event.translationX, y: event.y - event.translationY });
        dragEnd.set({ x: event.x, y: event.y });
      }
    },
    onUpdate: (event) => {
      'worklet';
      if (drawing.get()) {
        dragEnd.set({ x: event.x, y: event.y });
        return;
      }
      const currentFit = fitValue.get();
      const currentView = viewValue.get();
      if (!currentFit || !currentView) return;
      const next = clampTransform({ zoom: zoom.get(), tx: tx.get() + event.changeX, ty: ty.get() + event.changeY }, currentFit, currentView);
      tx.set(next.tx);
      ty.set(next.ty);
    },
    onDeactivate: () => {
      'worklet';
      if (!drawing.get()) return;
      drawing.set(false);
      const currentFit = fitValue.get();
      if (!currentFit) return;
      const box = boxFromDrag(dragStart.get(), dragEnd.get(), { zoom: zoom.get(), tx: tx.get(), ty: ty.get() }, currentFit);
      if (box && onDrawBox) scheduleOnRN(onDrawBox, box);
    },
  });

  /** A point in the view as fractions of the photo, or null in the margins. */
  const toPhoto = (x: number, y: number): Point | null => {
    if (!fit) return null;
    const point = screenToFraction(x, y, { zoom: zoom.get(), tx: tx.get(), ty: ty.get() }, fit);
    if (point.x < 0 || point.y < 0 || point.x > 1 || point.y > 1) return null;
    return point;
  };

  const holdAt = (point: Point): OutlineHold | null => {
    if (!fit) return null;
    const candidates = scene.hittableIds ? scene.holds.filter((hold) => scene.hittableIds?.has(hold.id)) : scene.holds;
    const pixelsPerPoint = photo.width / (fit.width * zoom.get());
    return hitTest([point.x * photo.width, point.y * photo.height], candidates, photo.width, photo.height, TAP_TOLERANCE * pixelsPerPoint);
  };

  /** Several holds within a fingertip of the tap and none under it: zoom in rather than pick one. */
  const zoomIfCrowded = (point: Point, x: number, y: number): boolean => {
    if (!fit || !view || !onTapHold) return false;
    const current = { zoom: zoom.get(), tx: tx.get(), ty: ty.get() };
    if (current.zoom >= CROWDED_ZOOM_LIMIT) return false;
    const candidates = scene.hittableIds ? scene.holds.filter((hold) => scene.hittableIds?.has(hold.id)) : scene.holds;
    const tolerance = TAP_TOLERANCE * (photo.width / (fit.width * current.zoom));
    if (!crowdedAt([point.x * photo.width, point.y * photo.height], candidates, photo.width, photo.height, tolerance)) return false;
    const next = clampTransform(zoomAround(current, CROWDED_ZOOM_STEP, x, y), fit, view);
    if (reduceMotion) {
      zoom.set(next.zoom);
      tx.set(next.tx);
      ty.set(next.ty);
    } else {
      const timing = { duration: 250 };
      zoom.set(withTiming(next.zoom, timing));
      tx.set(withTiming(next.tx, timing));
      ty.set(withTiming(next.ty, timing));
    }
    settle(next.zoom);
    showToast('Zoomed in. Tap the hold you meant.');
    return true;
  };

  const tap = useTapGesture({
    runOnJS: true,
    onActivate: (event) => {
      const point = toPhoto(event.x, event.y);
      if (!point) return;
      if (!drawMode && zoomIfCrowded(point, event.x, event.y)) return;
      const hold = drawMode ? null : holdAt(point);
      if (hold) onTapHold?.(hold);
      else onTapBlank?.(point);
    },
  });

  const longPress = useLongPressGesture({
    runOnJS: true,
    minDuration: 450,
    onActivate: (event) => {
      const point = toPhoto(event.x, event.y);
      if (point) onLongPress?.(point, holdAt(point));
    },
  });

  const gesture = useSimultaneousGestures(pinch, pan, useExclusiveGestures(longPress, tap));

  const contentStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: tx.get() }, { translateY: ty.get() }, { scale: zoom.get() }],
  }));

  const dragStyle = useAnimatedStyle(() => {
    if (!drawing.get()) return { opacity: 0, left: 0, top: 0, width: 0, height: 0 };
    const start = dragStart.get();
    const end = dragEnd.get();
    return {
      opacity: 1,
      left: Math.min(start.x, end.x),
      top: Math.min(start.y, end.y),
      width: Math.abs(end.x - start.x),
      height: Math.abs(end.y - start.y),
    };
  });

  const onLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width > 0 && height > 0 && (width !== view?.width || height !== view?.height)) setView({ width, height });
  };

  return (
    <GestureDetector gesture={gesture}>
      <View style={[styles.viewport, style]} onLayout={onLayout} accessible accessibilityRole="image" accessibilityLabel={accessibilityLabel}>
        {fit ? (
          <Animated.View style={[styles.content, { width: fit.width, height: fit.height }, contentStyle]}>
            <Image source={{ uri: photo.uri }} style={StyleSheet.absoluteFill} contentFit="fill" allowDownscaling={false} transition={0} />
            <WallOverlay
              scene={scene}
              maskId={maskId}
              width={fit.width}
              height={fit.height}
              imageWidth={photo.width}
              imageHeight={photo.height}
              px={photo.width / (fit.width * settledZoom)}
            />
          </Animated.View>
        ) : null}
        <Animated.View pointerEvents="none" style={[styles.drag, dragStyle]}>
          <View style={styles.dragInner} />
        </Animated.View>
        {toast}
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  viewport: { flex: 1, overflow: 'hidden', backgroundColor: '#0A0A0A' },
  content: { position: 'absolute', left: 0, top: 0, transformOrigin: 'top left' },
  drag: { position: 'absolute', borderWidth: 3, borderColor: '#000', borderRadius: 2 },
  dragInner: { flex: 1, borderWidth: 2, borderColor: '#fff', borderStyle: 'dashed', backgroundColor: 'rgba(255,255,255,0.12)' },
});
