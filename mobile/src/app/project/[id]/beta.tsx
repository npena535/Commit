// Beta (DESIGN.md "Beta"): one move at a time, only after the climber asks. On the photo: markers for
// each hand and foot, one arrow and a pink numbered badge. Below: "Move 3 of 7", the limb and target,
// then a single cue, with Back, Next, Another option and Hide beta. Also shows the climber's own beta.
// Every suggestion is a hypothesis from hold positions (PRD "Research boundary").
import * as Haptics from 'expo-haptics';
import { router, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';

import { BetaLayer } from '@/beta/BetaLayer';
import { type BetaPlan, betaInputFor, describeSequence, LIMB_NAMES, planBeta, type Reach, samePlan } from '@/beta/planner';
import { deleteBeta, getSetting, saveBeta, setSetting } from '@/db/repository';
import { useProject } from '@/db/useProject';
import { capitalise, newId } from '@/lib/format';
import { resolveStoredPath } from '@/photos/photos';
import { holdNumbers } from '@/session/holds';
import { colors, space } from '@/theme/tokens';
import { AppText } from '@/ui/AppText';
import { Button } from '@/ui/Button';
import { GlassIconButton, PhotoTopBar, Sheet, useToast } from '@/ui/Chrome';
import { Note, Segmented } from '@/ui/Controls';
import { useReduceMotion } from '@/ui/useReduceMotion';
import { positionLabel, unionBox } from '@/wall/geometry';
import { WallView } from '@/wall/WallView';

const REACH_KEY = 'beta.reach';
const REACH_OPTIONS: { value: Reach; label: string }[] = [
  { value: 'shorter', label: 'Shorter reach' },
  { value: 'average', label: 'Average' },
  { value: 'taller', label: 'Taller reach' },
];

export default function BetaScreen() {
  const { id, mine } = useLocalSearchParams<{ id: string; mine?: string }>();
  const showMine = mine === '1';
  const db = useSQLiteContext();
  const reduceMotion = useReduceMotion();
  const { project, reload } = useProject(id);
  const [reach, setReach] = useState<Reach | null>(null);
  const [plans, setPlans] = useState<BetaPlan[] | null>(null);
  const [index, setIndex] = useState(0);
  const [step, setStep] = useState(0);
  const [animate, setAnimate] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [toast, showToast] = useToast();

  useEffect(() => {
    let active = true;
    getSetting(db, REACH_KEY)
      .then((value) => {
        if (active) setReach(value === 'shorter' || value === 'taller' ? value : 'average');
      })
      .catch(() => active && setReach('average'));
    return () => {
      active = false;
    };
  }, [db]);

  // Plan after the screen has painted: the search can take up to a second and a half.
  const versionId = project?.version.id;
  // Only "My beta" depends on the saved sequence; compared by content, since every reload parses it anew.
  // Keeping a suggestion saves it and reloads, which must not reset the suggestion on screen.
  const savedKey = showMine ? JSON.stringify(project?.myBeta?.states ?? null) : null;
  useEffect(() => {
    if (!project || !reach) return;
    const timer = setTimeout(() => {
      const photo = { width: project.project.photo_width, height: project.project.photo_height };
      const { input } = betaInputFor(project.climbed, project.version, photo);
      const plan = showMine && project.myBeta ? describeSequence(input, project.myBeta.states) : planBeta(input, { reach });
      setPlans([plan]);
      setIndex(0);
      setStep(0);
      setAnimate(false);
    }, 16);
    return () => clearTimeout(timer);
    // Re-plan when the holds, the reach or the saved beta change, not on every reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [versionId, reach, showMine, savedKey]);

  // Play: advance one move at a time, slower with Reduce Motion.
  const plan = plans?.[index] ?? null;
  const total = plan?.ok ? plan.steps.length - 1 : 0;
  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(
      () => {
        if (step >= total) {
          setPlaying(false);
          return;
        }
        setAnimate(true);
        setStep(step + 1);
      },
      reduceMotion ? 2600 : 1700,
    );
    return () => clearTimeout(timer);
  }, [playing, step, total, reduceMotion]);

  if (project === undefined) return <View style={styles.screen} />;
  if (project === null) {
    return (
      <View style={[styles.screen, styles.missing]}>
        <AppText variant="body" color={colors.white}>
          This problem is no longer on this phone.
        </AppText>
        <Button title="Back" variant="onPhoto" onPress={() => router.back()} />
      </View>
    );
  }

  const { project: row, version, climbed, confirmed, holds } = project;
  const photo = { uri: resolveStoredPath(row.photo_path), width: row.photo_width, height: row.photo_height };
  const numbers = holdNumbers(climbed);
  const byId = new Map(holds.map((hold) => [hold.id, hold]));
  const current = plan?.ok ? plan.steps[Math.min(step, total)] : null;
  const previous = plan?.ok && step > 0 ? plan.steps[step - 1].state : null;
  const { guessed } = betaInputFor(climbed, version, photo);
  const mineMode = showMine && Boolean(project.myBeta);

  const go = (next: number) => {
    if (!plan?.ok) return;
    const clamped = Math.max(0, Math.min(total, next));
    if (clamped === step) return;
    setAnimate(clamped === step + 1);
    setStep(clamped);
    Haptics.selectionAsync().catch(() => undefined);
  };

  const another = () => {
    if (!plans || !reach) return;
    setPlaying(false);
    const { input } = betaInputFor(climbed, version, photo);
    const next = planBeta(input, { reach, avoid: plans });
    if (!next.ok || plans.some((item) => samePlan(item, next))) {
      if (plans.length > 1) {
        const wrapped = (index + 1) % plans.length;
        setIndex(wrapped);
        setStep(0);
        setAnimate(false);
        showToast(`No more options. Showing option ${wrapped + 1}.`);
      } else {
        showToast('No other sensible option for these holds');
      }
      return;
    }
    setPlans([...plans, next]);
    setIndex(plans.length);
    setStep(0);
    setAnimate(false);
  };

  const changeReach = (value: Reach) => {
    setPlaying(false);
    setReach(value);
    setSetting(db, REACH_KEY, value).catch(() => undefined);
  };

  const keep = async () => {
    if (!plan?.ok) return;
    await saveBeta(db, {
      id: newId(),
      projectId: row.id,
      versionId: version.id,
      source: 'suggested',
      states: plan.steps.map((item) => item.state),
      reach,
      now: new Date().toISOString(),
    });
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
    showToast('Kept as your beta');
    reload();
  };

  const forget = () => {
    Alert.alert('Delete your beta?', 'Suggestions stay available.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          deleteBeta(db, row.id)
            .then(() => router.back())
            .catch(() => undefined);
        },
      },
    ]);
  };

  // Words for this step.
  let title = 'Working out a sequence…';
  let body = '';
  let target: string | null = null;
  let cue: string | null = null;
  if (plan && !plan.ok) {
    title = 'No suggestion yet';
    body = plan.reason;
  } else if (current) {
    title = step === 0 ? 'Start position' : `Move ${step} of ${total}`;
    body = `${current.text} ${current.purpose}`;
    if (current.limb && current.to) {
      const hold = byId.get(current.to);
      target = `${capitalise(LIMB_NAMES[current.limb])} to hold ${numbers.get(current.to) ?? '?'}${hold ? `, ${positionLabel(hold.center)}` : ''}`;
    }
    cue = current.cue;
    if (step === 0 && guessed.length && !mineMode) {
      cue = `No ${guessed.join(' or ')} marked, so Commit guessed ${guessed.length > 1 ? 'them' : 'it'}. Edit holds to set ${guessed.length > 1 ? 'them' : 'it'}.`;
    }
    if (step === total && version.top_out) cue = 'Then top out: get your chest over the top, walk your hands back and press up.';
  }

  const tag = mineMode ? 'My beta' : plans && plans.length > 1 ? `Suggested beta · option ${index + 1}` : 'Suggested beta';

  return (
    <View style={styles.screen}>
      <StatusBar style="light" />
      <WallView
        photo={photo}
        scene={{
          holds,
          focusIds: confirmed,
          faintIds: confirmed,
          strongIds: current?.to ? new Set([current.to]) : new Set(),
          hittableIds: confirmed,
          decoration: current ? (context) => <BetaLayer {...context} step={current} previous={previous} number={step} animate={animate} /> : undefined,
        }}
        focus={{ box: climbed.length ? unionBox(climbed.map((hold) => hold.bbox), 0) : null, key: version.id, pad: 0.2, maxZoom: 4 }}
        accessibilityLabel={`Wall photo showing ${title.toLowerCase()} of the ${mineMode ? 'saved' : 'suggested'} beta. The move is described below.`}
      />
      {toast}
      <PhotoTopBar
        left={<GlassIconButton icon="chevron.left" label="Hide beta" onPress={() => router.back()} />}
        center={
          <View style={styles.tag}>
            <AppText variant="detailMedium" color={colors.white}>
              {tag}
            </AppText>
          </View>
        }
      />
      <Sheet maxHeight="50%">
        <AppText variant="detail" color={colors.text3}>
          {mineMode ? 'Your sequence. Edit it any time.' : 'A guess from hold positions. Test it and keep what works.'}
        </AppText>
        <View accessibilityLiveRegion="polite" style={styles.words}>
          <AppText variant="heading" accessibilityRole="header">
            {title}
          </AppText>
          {target ? <AppText variant="action">{target}</AppText> : null}
          {body ? <AppText variant="body">{body}</AppText> : null}
        </View>
        {cue ? <Note>{cue}</Note> : null}
        {mineMode && project.myBeta && project.myBeta.version_id !== version.id ? <Note>Recorded before the holds were last edited.</Note> : null}

        {plan?.ok ? (
          <View style={styles.row}>
            <Button title="Back" compact grow disabled={step === 0} onPress={() => go(step - 1)} />
            <Button
              title={playing ? 'Pause' : 'Play'}
              icon={playing ? 'pause.fill' : 'play.fill'}
              compact
              onPress={() => {
                if (!playing && step >= total) {
                  setStep(0);
                  setAnimate(false);
                }
                setPlaying(!playing);
              }}
            />
            <Button title={step === 0 ? 'First move' : 'Next'} variant="primary" compact grow disabled={step === total} onPress={() => go(step + 1)} />
          </View>
        ) : null}

        {!mineMode ? (
          <>
            <Segmented<Reach> options={REACH_OPTIONS} value={reach} onChange={changeReach} />
            <View style={styles.row}>
              <Button title="Another option" variant="plain" compact grow disabled={!plan?.ok} onPress={another} />
              <Button title="Keep as my beta" variant="plain" compact grow disabled={!plan?.ok} onPress={() => keep().catch(() => undefined)} />
            </View>
          </>
        ) : (
          <View style={styles.row}>
            <Button title="Record again" variant="plain" compact grow onPress={() => router.push({ pathname: '/project/[id]/record', params: { id: row.id } })} />
            <Button title="Delete" variant="plain" compact grow onPress={forget} />
          </View>
        )}
        <Button title="Hide beta" variant="plain" compact onPress={() => router.back()} />
        {plan?.ok && !mineMode ? (
          <AppText variant="detail" color={colors.text3}>
            {plan.notes.join(' ')}
          </AppText>
        ) : null}
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.night },
  missing: { alignItems: 'center', justifyContent: 'center', gap: space.gap, padding: space.margin },
  tag: { backgroundColor: colors.nightGlass, borderColor: colors.hairlineOnPhoto, borderWidth: 1, borderRadius: 4, paddingHorizontal: 6, paddingVertical: 1 },
  words: { gap: 4 },
  row: { flexDirection: 'row', gap: space.gap },
});
