// Record my beta (PRD step 7: "save their own beta"). Set the start position, then for each move choose
// a hand or foot and tap the hold it goes to. The words come from the same describer as suggestions.
import * as Haptics from 'expo-haptics';
import { router, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { StatusBar } from 'expo-status-bar';
import { useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';

import { BetaLayer } from '@/beta/BetaLayer';
import { betaInputFor, type BodyState, describeSequence, type Limb, LIMB_NAMES, LIMBS } from '@/beta/planner';
import { saveBeta } from '@/db/repository';
import { type LoadedProject, useProject } from '@/db/useProject';
import { capitalise, newId } from '@/lib/format';
import { resolveStoredPath } from '@/photos/photos';
import { colors, space } from '@/theme/tokens';
import { AppText } from '@/ui/AppText';
import { Button } from '@/ui/Button';
import { GlassIconButton, PhotoTopBar, Sheet, useToast } from '@/ui/Chrome';
import { Chip, Note } from '@/ui/Controls';
import { type OutlineHold, unionBox } from '@/wall/geometry';
import { WallView } from '@/wall/WallView';

type Phase = 'start' | 'moves';

function initialStart(project: LoadedProject): BodyState | null {
  const photo = { width: project.project.photo_width, height: project.project.photo_height };
  const { input } = betaInputFor(project.climbed, project.version, photo);
  const starts = input.startIds.map((id) => project.climbed.find((hold) => hold.id === id)).filter((hold): hold is OutlineHold => Boolean(hold));
  if (!starts.length) return null;
  const sorted = [...starts].sort((a, b) => a.center.x - b.center.x);
  return { LH: sorted[0].id, RH: sorted[sorted.length - 1].id, LF: null, RF: null };
}

export default function RecordScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { project } = useProject(id);
  if (project === undefined) return <View style={styles.screen} />;
  if (project === null || !initialStart(project)) {
    return (
      <View style={[styles.screen, styles.missing]}>
        <AppText variant="body" color={colors.white}>
          {project ? 'This problem has no holds to record a beta on.' : 'This problem is no longer on this phone.'}
        </AppText>
        <Button title="Back" variant="onPhoto" onPress={() => router.back()} />
      </View>
    );
  }
  return <Recorder project={project} />;
}

function Recorder({ project }: { project: LoadedProject }) {
  const db = useSQLiteContext();
  const [phase, setPhase] = useState<Phase>('start');
  const [states, setStates] = useState<BodyState[]>(() => [initialStart(project) as BodyState]);
  const [limb, setLimb] = useState<Limb>('LF');
  const [saving, setSaving] = useState(false);
  const [toast, showToast] = useToast();

  const { project: row, version, climbed, confirmed, holds } = project;
  const photo = { uri: resolveStoredPath(row.photo_path), width: row.photo_width, height: row.photo_height };
  const { input } = betaInputFor(climbed, version, photo);
  const described = describeSequence(input, states);
  const steps = described.ok ? described.steps : [];
  const last = states[states.length - 1];
  const current = steps[steps.length - 1] ?? null;
  const previous = states.length > 1 ? states[states.length - 2] : null;

  const tapHold = (hold: OutlineHold) => {
    if (phase === 'start') {
      const start = states[0];
      const isFoot = limb[1] === 'F';
      const value = isFoot && start[limb] === hold.id ? null : hold.id;
      setStates([{ ...start, [limb]: value }]);
      Haptics.selectionAsync().catch(() => undefined);
      return;
    }
    if (last[limb] === hold.id) {
      showToast(`Your ${LIMB_NAMES[limb]} is already there`);
      return;
    }
    setStates([...states, { ...last, [limb]: hold.id }]);
    Haptics.selectionAsync().catch(() => undefined);
  };

  const smear = () => {
    if (limb[1] !== 'F') return;
    if (phase === 'start') setStates([{ ...states[0], [limb]: null }]);
    else if (last[limb] !== null) setStates([...states, { ...last, [limb]: null }]);
  };

  const save = async () => {
    if (states.length < 2) {
      showToast('Record at least one move');
      return;
    }
    if (!described.ok) {
      Alert.alert('Can’t save this beta', described.reason);
      return;
    }
    setSaving(true);
    try {
      await saveBeta(db, { id: newId(), projectId: row.id, versionId: version.id, source: 'climber', states, reach: null, now: new Date().toISOString() });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
      router.back();
    } catch (error) {
      setSaving(false);
      Alert.alert('Could not save', (error as Error).message);
    }
  };

  const hint =
    phase === 'start'
      ? `Choose a hand or foot, then tap its start hold. Tap a foot's hold again to smear instead.`
      : `Choose what moves, then tap the hold it goes to.`;

  return (
    <View style={styles.screen}>
      <StatusBar style="light" />
      <WallView
        photo={photo}
        scene={{
          holds,
          focusIds: confirmed,
          faintIds: confirmed,
          hittableIds: confirmed,
          strongIds: new Set(),
          decoration: current ? (context) => <BetaLayer {...context} step={current} previous={previous} number={states.length - 1} animate={false} /> : undefined,
        }}
        focus={{ box: climbed.length ? unionBox(climbed.map((hold) => hold.bbox), 0) : null, key: version.id, pad: 0.2, maxZoom: 4 }}
        onTapHold={tapHold}
        accessibilityLabel="Wall photo. Choose a hand or foot below, then tap a hold on the photo."
      />
      {toast}
      <PhotoTopBar left={<GlassIconButton icon="xmark" label="Cancel" onPress={() => router.back()} />} />
      <Sheet maxHeight="52%">
        <AppText variant="heading" accessibilityRole="header">
          {phase === 'start' ? 'Your start position' : `Move ${states.length}`}
        </AppText>
        <AppText variant="detail" color={colors.text2}>
          {hint}
        </AppText>
        <View style={styles.wrap} accessibilityRole="radiogroup">
          {LIMBS.map((item) => (
            <Chip key={item} label={capitalise(LIMB_NAMES[item])} selected={limb === item} onPress={() => setLimb(item)} />
          ))}
        </View>
        <View style={styles.row}>
          {limb[1] === 'F' ? <Button title="Smear this foot" compact grow onPress={smear} /> : null}
          {phase === 'moves' ? (
            <Button title="Undo" icon="arrow.uturn.backward" compact grow disabled={states.length < 2} onPress={() => setStates(states.slice(0, -1))} />
          ) : null}
        </View>
        {phase === 'start' ? (
          <Button
            title="Start position done"
            variant="primary"
            onPress={() => {
              setPhase('moves');
              setLimb('RH');
            }}
          />
        ) : (
          <>
            {steps.map((item) => (
              <AppText key={item.index} variant="detail" color={colors.text2}>
                {item.index === 0 ? 'Start: ' : `${item.index}. `}
                {item.text}
              </AppText>
            ))}
            {!described.ok ? <Note>{described.reason}</Note> : null}
            <Button title="Save my beta" variant="primary" busy={saving} disabled={states.length < 2} onPress={save} />
          </>
        )}
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.night },
  missing: { alignItems: 'center', justifyContent: 'center', gap: space.gap, padding: space.margin },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  row: { flexDirection: 'row', gap: space.gap },
});
