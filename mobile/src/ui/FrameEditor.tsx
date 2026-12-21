// Drag the corners (or the middle) of a box around the problem. Only that part is analysed.
import { Image } from 'expo-image';
import { useRef, useState } from 'react';
import { type LayoutChangeEvent, StyleSheet, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';

import { aspectFit, type Box } from '@/wall/geometry';
import { type Corner, cornerNear, insideFrame, moveCorner, moveFrame } from '@/wall/frame';

const HANDLE_REACH = 44;

type Grab = { kind: 'corner'; corner: Corner } | { kind: 'move'; start: Box } | null;

export function FrameEditor({ photo, frame, onChange }: { photo: { uri: string; width: number; height: number }; frame: Box; onChange: (frame: Box) => void }) {
  const [view, setView] = useState<{ width: number; height: number } | null>(null);
  const grab = useRef<Grab>(null);
  const fit = view ? aspectFit(view.width, view.height, photo.width, photo.height) : null;

  const toPhoto = (x: number, y: number) => (fit ? { x: (x - fit.left) / fit.width, y: (y - fit.top) / fit.height } : { x: 0, y: 0 });

  const pan = usePanGesture({
    runOnJS: true,
    minDistance: 0,
    onBegin: (event) => {
      if (!fit) return;
      const point = toPhoto(event.x, event.y);
      const corner = cornerNear(frame, point.x, point.y, HANDLE_REACH / fit.width, HANDLE_REACH / fit.height);
      grab.current = corner ? { kind: 'corner', corner } : insideFrame(frame, point.x, point.y) ? { kind: 'move', start: frame } : null;
    },
    onUpdate: (event) => {
      const current = grab.current;
      if (!fit || !current) return;
      if (current.kind === 'corner') {
        const point = toPhoto(event.x, event.y);
        onChange(moveCorner(frame, current.corner, point.x, point.y));
      } else {
        onChange(moveFrame(current.start, event.translationX / fit.width, event.translationY / fit.height));
      }
    },
    onFinalize: () => {
      grab.current = null;
    },
  });

  const onLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width > 0 && height > 0) setView({ width, height });
  };

  const box = fit
    ? { left: fit.left + frame.x * fit.width, top: fit.top + frame.y * fit.height, width: frame.width * fit.width, height: frame.height * fit.height }
    : null;

  return (
    <GestureDetector gesture={pan}>
      <View
        style={StyleSheet.absoluteFill}
        onLayout={onLayout}
        accessible
        accessibilityLabel="Your wall photo with a frame around the area to analyse. Drag its corners to frame the problem, or leave it on the whole photo."
      >
        <Image source={{ uri: photo.uri }} style={StyleSheet.absoluteFill} contentFit="contain" />
        {fit && box ? (
          <>
            {/* Dim everything outside the frame. */}
            <View pointerEvents="none" style={[styles.shade, { left: fit.left, top: fit.top, width: fit.width, height: box.top - fit.top }]} />
            <View pointerEvents="none" style={[styles.shade, { left: fit.left, top: box.top + box.height, width: fit.width, height: fit.top + fit.height - box.top - box.height }]} />
            <View pointerEvents="none" style={[styles.shade, { left: fit.left, top: box.top, width: box.left - fit.left, height: box.height }]} />
            <View pointerEvents="none" style={[styles.shade, { left: box.left + box.width, top: box.top, width: fit.left + fit.width - box.left - box.width, height: box.height }]} />
            <View pointerEvents="none" style={[styles.frame, box]}>
              <View style={styles.frameInner} />
            </View>
            {(
              [
                [box.left, box.top],
                [box.left + box.width, box.top],
                [box.left, box.top + box.height],
                [box.left + box.width, box.top + box.height],
              ] as const
            ).map(([x, y], index) => (
              <View key={index} pointerEvents="none" style={[styles.handle, { left: x - 11, top: y - 11 }]} />
            ))}
          </>
        ) : null}
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  shade: { position: 'absolute', backgroundColor: 'rgba(0, 0, 0, 0.55)' },
  frame: { position: 'absolute', borderWidth: 1, borderColor: '#000' },
  frameInner: { flex: 1, borderWidth: 2, borderColor: '#fff' },
  handle: { position: 'absolute', width: 22, height: 22, borderRadius: 11, backgroundColor: '#fff', borderWidth: 2, borderColor: '#000' },
});
