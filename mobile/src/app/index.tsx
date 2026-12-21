// Scan (DESIGN.md): black surround, live camera, small white wordmark, "Fit the start and finish in
// frame" above a white shutter, Photos on the left and Projects on the right. After a photo: frame the
// problem, then analyse with a cancellable progress label and a "Mark holds myself" way out.
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { router, useFocusEffect } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { prepareUprightPhoto } from '@/photos/photos';
import { draftFromProblem } from '@/session/draft';
import { manualAnalysis, type SessionPhoto, useSession } from '@/session/SessionContext';
import { colors, size, space } from '@/theme/tokens';
import { AppText } from '@/ui/AppText';
import { Button } from '@/ui/Button';
import { GlassIconButton, PhotoTopBar } from '@/ui/Chrome';
import { SampleTag } from '@/ui/Controls';
import { FrameEditor } from '@/ui/FrameEditor';
import { Icon } from '@/ui/Icon';
import { AnalysisError } from '@/vision/adapter';
import { loadSamplePhoto, sampleAdapter } from '@/vision/sample';
import { useVision } from '@/vision/VisionContext';
import { type Box, isWholePhoto, WHOLE_PHOTO } from '@/wall/geometry';

type Phase =
  | { kind: 'camera' }
  | { kind: 'preparing' }
  | { kind: 'framing' }
  | { kind: 'analysing'; stalled: boolean }
  | { kind: 'stopped'; message: string };

/** After this long, offer to mark holds by hand while the server keeps working. */
const STALL_MS = 20_000;

export default function ScanScreen() {
  const insets = useSafeAreaInsets();
  const session = useSession();
  const vision = useVision();
  const [permission, requestPermission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [focused, setFocused] = useState(true);
  const [phase, setPhase] = useState<Phase>(session.photo ? { kind: 'framing' } : { kind: 'camera' });
  const [frame, setFrame] = useState<Box>(session.region ?? WHOLE_PHOTO);
  const controller = useRef<AbortController | null>(null);
  const photo = session.photo;

  // Saving a problem (or leaving an edit) clears the session: start again from the camera.
  if (!photo && phase.kind !== 'camera' && phase.kind !== 'preparing') setPhase({ kind: 'camera' });

  // The camera runs only while this screen is visible.
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );

  const acceptPhoto = async (uri: string, name: string) => {
    setPhase({ kind: 'preparing' });
    try {
      const prepared = await prepareUprightPhoto(uri, name);
      session.setPhoto({ ...prepared, synthetic: false });
      setFrame(WHOLE_PHOTO);
      setPhase({ kind: 'framing' });
    } catch (error) {
      setPhase({ kind: 'camera' });
      Alert.alert('That photo could not be opened', (error as Error).message);
    }
  };

  const takePhoto = async () => {
    if (!camera.current || !cameraReady) return;
    try {
      const picture = await camera.current.takePictureAsync({ quality: 0.92 });
      await acceptPhoto(picture.uri, 'wall.jpg');
    } catch (error) {
      Alert.alert('The photo was not taken', (error as Error).message);
    }
  };

  const choosePhoto = async () => {
    // The system photo picker needs no library permission.
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1, exif: false });
    if (result.canceled || !result.assets.length) return;
    const asset = result.assets[0];
    await acceptPhoto(asset.uri, asset.fileName ?? 'wall.jpg');
  };

  const trySample = async () => {
    try {
      const sample = await loadSamplePhoto();
      const samplePhoto: SessionPhoto = { ...sample, synthetic: true };
      session.setPhoto(samplePhoto);
      const result = await sampleAdapter.analyse(sample, { region: null });
      session.setAnalysis(result.analysis, null, 'sample');
      setPhase({ kind: 'framing' });
      router.push('/pick');
    } catch (error) {
      Alert.alert('The sample wall could not be loaded', (error as Error).message);
    }
  };

  const retake = () => {
    controller.current?.abort();
    session.setPhoto(null);
    setPhase({ kind: 'camera' });
  };

  const markManually = () => {
    if (!photo) return;
    controller.current?.abort();
    const region = isWholePhoto(frame) ? null : frame;
    session.setRegion(region);
    session.startDraft(draftFromProblem(null), { analysis: manualAnalysis(photo, region), source: 'manual' });
    setPhase({ kind: 'framing' });
    router.push('/check');
  };

  const findHolds = async () => {
    if (!photo) return;
    if (photo.synthetic) {
      router.push('/pick');
      return;
    }
    const adapter = vision.adapter;
    if (!adapter) {
      setPhase({
        kind: 'stopped',
        message: "No vision server is set. Add your computer's address in Settings, or mark the holds yourself.",
      });
      return;
    }
    if (!(await vision.confirmUpload(adapter))) {
      setPhase({ kind: 'stopped', message: 'Photo not sent. Mark the holds yourself, or send it when you are ready.' });
      return;
    }
    const region = isWholePhoto(frame) ? null : frame;
    session.setRegion(region);
    const abort = new AbortController();
    controller.current?.abort();
    controller.current = abort;
    setPhase({ kind: 'analysing', stalled: false });
    const stall = setTimeout(() => setPhase((current) => (current.kind === 'analysing' ? { kind: 'analysing', stalled: true } : current)), STALL_MS);
    try {
      const result = await adapter.analyse(photo, { region, signal: abort.signal });
      if (controller.current !== abort) return;
      const { width, height } = result.analysis.image;
      if (width !== photo.width || height !== photo.height) {
        Alert.alert('Outlines may be misaligned', `The phone sent a ${photo.width}×${photo.height} photo but the analysis used ${width}×${height}.`);
      }
      session.setAnalysis(result.analysis, result.outlineKey, 'server');
      setPhase({ kind: 'framing' });
      router.push('/pick');
    } catch (error) {
      if (controller.current !== abort) return;
      const message = error instanceof AnalysisError ? error.message : `Analysis failed: ${(error as Error).message}`;
      setPhase({ kind: 'stopped', message });
    } finally {
      clearTimeout(stall);
      if (controller.current === abort) controller.current = null;
    }
  };

  const cancelAnalysis = () => {
    controller.current?.abort();
    controller.current = null;
    setPhase({ kind: 'stopped', message: 'Analysis cancelled. Your photo is still here.' });
  };

  const showPhoto = photo && phase.kind !== 'camera';
  const prompt =
    phase.kind === 'framing' ? 'Drag the corners around the problem, start to finish' : phase.kind === 'camera' ? 'Fit the start and finish in frame' : null;

  return (
    <View style={styles.screen}>
      <StatusBar style="light" />
      <View style={[styles.viewfinder, { marginTop: insets.top + 52 }]}>
        {showPhoto ? (
          phase.kind === 'framing' ? (
            <FrameEditor photo={photo} frame={frame} onChange={setFrame} />
          ) : (
            <Image source={{ uri: photo.uri }} style={StyleSheet.absoluteFill} contentFit="contain" accessibilityLabel="Your wall photo" />
          )
        ) : phase.kind === 'preparing' ? (
          <ActivityIndicator color={colors.white} style={styles.centered} />
        ) : (
          <CameraArea
            granted={Boolean(permission?.granted)}
            canAsk={permission?.canAskAgain ?? true}
            loading={!permission}
            active={focused && phase.kind === 'camera'}
            cameraRef={camera}
            onReady={() => setCameraReady(true)}
            onRequest={requestPermission}
          />
        )}
        {phase.kind === 'analysing' ? (
          <View style={styles.progress} accessibilityLiveRegion="polite">
            <ActivityIndicator color={colors.white} />
            <AppText variant="detailMedium" color={colors.white}>
              {phase.stalled ? 'Still working. Framing a smaller area is faster.' : 'Finding holds… about 5–25 seconds'}
            </AppText>
          </View>
        ) : null}
      </View>

      <PhotoTopBar
        left={
          showPhoto ? (
            <GlassIconButton icon="xmark" label="Retake" onPress={retake} />
          ) : (
            <AppText variant="wordmark" color={colors.white} accessibilityRole="header" style={styles.wordmark}>
              Commit
            </AppText>
          )
        }
        center={photo?.synthetic && showPhoto ? <SampleTag onPhoto /> : null}
        right={<GlassIconButton icon="gearshape" label="Analysis settings" onPress={() => router.push('/settings')} />}
      />

      <View style={[styles.controls, { paddingBottom: insets.bottom + space.gap }]}>
        {prompt ? (
          <AppText variant="body" color={colors.white} style={styles.prompt}>
            {prompt}
          </AppText>
        ) : null}

        {phase.kind === 'camera' || phase.kind === 'preparing' ? (
          <View style={styles.shutterRow}>
            <RoundAction icon="photo.on.rectangle" label="Photos" onPress={choosePhoto} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Take photo"
              accessibilityState={{ disabled: !cameraReady }}
              onPress={takePhoto}
              disabled={!permission?.granted || !cameraReady || phase.kind !== 'camera'}
              style={({ pressed }) => [styles.shutter, pressed && styles.shutterPressed, !permission?.granted && styles.shutterOff]}
            >
              <View style={styles.shutterInner} />
            </Pressable>
            <RoundAction icon="list.bullet" label="Projects" onPress={() => router.push('/projects')} />
          </View>
        ) : null}

        {phase.kind === 'framing' ? (
          <View style={styles.row}>
            <Button title="Mark holds myself" variant="onPhoto" onPress={markManually} grow />
            <Button title="Find holds" variant="primary" onPress={findHolds} grow />
          </View>
        ) : null}

        {phase.kind === 'analysing' ? (
          <View style={styles.row}>
            <Button title="Cancel" variant="onPhoto" onPress={cancelAnalysis} grow />
            {phase.stalled ? <Button title="Mark holds myself" variant="onPhoto" onPress={markManually} grow /> : null}
          </View>
        ) : null}

        {phase.kind === 'stopped' ? (
          <View style={styles.stopped}>
            <AppText variant="body" color={colors.white} style={styles.prompt} accessibilityLiveRegion="polite">
              {phase.message}
            </AppText>
            <View style={styles.row}>
              <Button title="Try again" variant="onPhoto" onPress={() => setPhase({ kind: 'framing' })} grow />
              <Button title="Mark holds myself" variant="primary" onPress={markManually} grow />
            </View>
          </View>
        ) : null}

        {__DEV__ && phase.kind === 'camera' ? (
          <Pressable accessibilityRole="button" onPress={trySample} style={styles.sampleLink} hitSlop={8}>
            <AppText variant="detail" color={colors.line}>
              Try the sample wall (synthetic, no server)
            </AppText>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

function CameraArea({
  granted,
  canAsk,
  loading,
  active,
  cameraRef,
  onReady,
  onRequest,
}: {
  granted: boolean;
  canAsk: boolean;
  loading: boolean;
  active: boolean;
  cameraRef: React.RefObject<CameraView | null>;
  onReady: () => void;
  onRequest: () => void;
}) {
  if (loading) return null;
  if (granted) {
    return active ? <CameraView ref={cameraRef} style={StyleSheet.absoluteFill} facing="back" onCameraReady={onReady} /> : null;
  }
  return (
    <View style={styles.permission}>
      <Icon name="camera" size={34} color={colors.white} />
      <AppText variant="body" color={colors.white} style={styles.prompt}>
        {canAsk ? 'Commit uses the camera to photograph the wall. You can also choose a photo.' : 'Camera access is off. Turn it on in Settings, or choose a photo.'}
      </AppText>
      <Button title={canAsk ? 'Allow camera' : 'Open Settings'} variant="onPhoto" onPress={canAsk ? onRequest : () => Linking.openSettings()} />
    </View>
  );
}

function RoundAction({ icon, label, onPress }: { icon: React.ComponentProps<typeof Icon>['name']; label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={styles.roundAction} hitSlop={6}>
      <View style={styles.roundIcon}>
        <Icon name={icon} size={20} color={colors.white} />
      </View>
      <AppText variant="detail" color={colors.white}>
        {label}
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.night },
  viewfinder: { flex: 1, overflow: 'hidden', backgroundColor: '#000' },
  centered: { flex: 1 },
  wordmark: { paddingVertical: 10, paddingLeft: 8 },
  controls: { paddingHorizontal: space.margin, paddingTop: space.gap, gap: space.gap },
  prompt: { textAlign: 'center' },
  shutterRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.gap },
  shutter: {
    width: 76,
    height: 76,
    borderRadius: 38,
    borderWidth: 4,
    borderColor: colors.white,
    alignItems: 'center',
    justifyContent: 'center',
  },
  shutterInner: { width: 60, height: 60, borderRadius: 30, backgroundColor: colors.white },
  shutterPressed: { transform: [{ scale: 0.94 }] },
  shutterOff: { opacity: 0.35 },
  roundAction: { alignItems: 'center', gap: 4, minWidth: 64 },
  roundIcon: {
    width: size.tap,
    height: size.tap,
    borderRadius: size.tap / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.nightGlass,
    borderWidth: size.hairline,
    borderColor: colors.hairlineOnPhoto,
  },
  row: { flexDirection: 'row', gap: space.gap },
  stopped: { gap: space.gap },
  progress: {
    position: 'absolute',
    alignSelf: 'center',
    bottom: space.margin,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: 'rgba(10, 10, 10, 0.8)',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  permission: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.gap, padding: space.margin },
  sampleLink: { alignSelf: 'center', paddingVertical: 4 },
});
