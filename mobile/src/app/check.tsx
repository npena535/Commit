// Check holds (DESIGN.md): "12 holds selected", "Tap to add or remove", S and F for start and finish,
// dashed outlines for uncertain holds, an accessible list, Undo always visible, "Save problem".
// PRD step 4: tap to toggle, long-press blank wall to add, pinch to zoom, a visible Add hold action.
import * as Haptics from 'expo-haptics';
import { Redirect, router, useNavigation, usePreventRemove } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { Alert, ScrollView, StyleSheet, View } from 'react-native';

import { createProject, saveVersion } from '@/db/repository';
import { capitalise, newId, plural } from '@/lib/format';
import { deleteProjectFiles, makeThumbnail, storeProjectPhoto } from '@/photos/photos';
import {
  confirmedFromDraft,
  defaultBoxAt,
  type DraftAction,
  draftReducer,
  makeManualHold,
  nextManualId,
  uncertainHoldIds,
  WALL_STYLES,
} from '@/session/draft';
import { useSession } from '@/session/SessionContext';
import { colors, space } from '@/theme/tokens';
import { AppText } from '@/ui/AppText';
import { Button } from '@/ui/Button';
import { GlassIconButton, PhotoTopBar, Sheet, useToast } from '@/ui/Chrome';
import { Chip, Note, SampleTag, Segmented } from '@/ui/Controls';
import { AnalysisError } from '@/vision/adapter';
import { useVision } from '@/vision/VisionContext';
import { type Box, type OutlineHold, type Point, unionBox } from '@/wall/geometry';
import { WallView } from '@/wall/WallView';

type Mode = 'holds' | 'start' | 'finish' | 'add';
type Leave = { to: 'back' } | { to: 'project'; id: string } | null;

export default function CheckScreen() {
  const session = useSession();
  const vision = useVision();
  const db = useSQLiteContext();
  const navigation = useNavigation();
  const { analysis, photo, draftState, editing, outlineKey, source } = session;
  const draft = draftState?.draft;
  // Two lines of one colour: once start and finish are marked, the server keeps the holds between them.
  // Without a server (sample, manual, a reopened project) or when that fails, the climber removes the
  // other line's holds by hand.
  const refineAdapter = source === 'server' ? vision.adapter : null;
  const refineSupported = Boolean(refineAdapter?.refine && draft?.sourceProblemId);
  const detectedIds = new Set(analysis?.holds.map((hold) => hold.id) ?? []);
  const refineStarts = draft?.startIds.filter((id) => detectedIds.has(id)) ?? [];
  const refineFinishes = draft?.finishIds.filter((id) => detectedIds.has(id)) ?? [];
  const endpointsMarked = Boolean(draft?.startIds.length && draft.finishIds.length);
  const [refineFailed, setRefineFailed] = useState(false);
  const refineUnavailable = !refineSupported || refineFailed || (endpointsMarked && !(refineStarts.length && refineFinishes.length));
  const askForEndpoints = Boolean(draft?.needsStartFinish && !draft.refined);
  /** True while the server narrows the proposal; it ends when the result is applied or the request fails. */
  const refining = askForEndpoints && !refineUnavailable && endpointsMarked;

  const [mode, setMode] = useState<Mode>(() => (askForEndpoints && !refineUnavailable ? 'start' : 'holds'));
  const [busy, setBusy] = useState<null | 'outlining' | 'saving'>(null);
  const working = busy ?? (refining ? 'refining' : null);
  const [refineNote, setRefineNote] = useState<string | null>(null);
  const [leave, setLeave] = useState<Leave>(null);
  const [toast, showToast] = useToast();
  const dispatch = (action: DraftAction) => session.dispatchDraft(action);

  // Ask before throwing away corrections (back button or swipe).
  const changed = Boolean(draftState?.undo.length);
  usePreventRemove(changed && working !== 'saving' && !leave, ({ data }) => {
    Alert.alert('Discard your changes?', 'The holds you marked on this problem will be lost.', [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: () => navigation.dispatch(data.action) },
    ]);
  });

  // Navigate only after the screen has re-rendered without the discard guard.
  useEffect(() => {
    if (!leave) return;
    if (leave.to === 'back') router.back();
    else {
      router.dismissTo('/');
      router.push({ pathname: '/project/[id]', params: { id: leave.id } });
    }
    session.clear();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leave]);

  useEffect(() => {
    if (!refining || !draftState || !analysis || !refineAdapter?.refine || !draftState.draft.sourceProblemId) return;
    let active = true;
    refineAdapter
      .refine(analysis, draftState.draft.sourceProblemId, refineStarts, refineFinishes)
      .then((result) => {
        if (!active) return;
        const preview = draftReducer(draftState, { type: 'refined', holdIds: result.hold_ids });
        dispatch({ type: 'refined', holdIds: result.hold_ids });
        setMode('holds');
        setRefineNote(`Kept ${plural(preview.draft.holdIds.length, 'hold')} between your start and finish. Tap any mistakes.`);
      })
      .catch((error: Error) => {
        if (!active) return;
        showToast(error.message);
        setRefineFailed(true);
        setMode('holds');
      });
    // Unmarking an endpoint mid-request ends `refining`; the late answer is then ignored.
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refining]);

  if (!analysis || !photo || !draftState || !draft) return leave ? null : <Redirect href="/" />;

  const holds: OutlineHold[] = [...analysis.holds, ...draft.manualHolds];
  const byId = new Map(holds.map((hold) => [hold.id, hold]));
  const selected = new Set(draft.holdIds);
  const sourceProblem = analysis.problems.find((problem) => problem.id === draft.sourceProblemId) ?? null;
  const uncertain = uncertainHoldIds(analysis, sourceProblem);
  const area = sourceProblem ? unionBox([sourceProblem.bbox], 0.12) : null;
  const nearby = holds.filter((hold) => {
    if (selected.has(hold.id)) return false;
    if (!area) return true;
    const { x, y } = hold.center;
    return x >= area.x && x <= area.x + area.width && y >= area.y && y <= area.y + area.height;
  });
  const badges = [
    ...draft.startIds.map((holdId) => ({ holdId, text: 'S' })),
    ...draft.finishIds.map((holdId) => ({ holdId, text: 'F', offset: draft.startIds.includes(holdId) ? 1 : 0 })),
  ];
  const canOutline = Boolean(outlineKey && source === 'server' && vision.adapter?.outline);

  const hints: Record<Mode, string> = {
    holds: 'Tap to add or remove. Long-press blank wall to add a hold.',
    start: 'Tap the start hold. Tap another for a split start.',
    finish: 'Tap the finish hold.',
    add: canOutline ? 'Tap a missed hold to outline it, or drag a box around it.' : 'Tap the centre of a missed hold, or drag a box around it.',
  };

  let note: string | null = refineNote;
  if (askForEndpoints) {
    note = refineUnavailable
      ? 'Another line of this colour may share these holds. Tap any that belong to it to remove them.'
      : `Another ${draft.colorLabel ?? ''} line may share these holds. Mark the start, then the finish, and Commit will keep the holds between them.`;
  }
  if (source === 'sample' && !note) note = 'Sample analysis recorded on a synthetic wall, not live detection.';

  const tapHold = (hold: OutlineHold) => {
    if (refining) return;
    if (mode === 'holds' || mode === 'add') {
      dispatch({ type: 'toggle', holdId: hold.id });
      Haptics.selectionAsync().catch(() => undefined);
      if (mode === 'add') setMode('holds');
      return;
    }
    const adding = !(mode === 'start' ? draft.startIds : draft.finishIds).includes(hold.id);
    dispatch({ type: 'endpoint', holdId: hold.id, kind: mode });
    Haptics.selectionAsync().catch(() => undefined);
    if (adding && mode === 'start' && askForEndpoints && !draft.finishIds.length) setMode('finish');
    else if (adding && mode === 'finish' && askForEndpoints) setMode('holds');
  };

  const addHold = async (prompt: { point?: Point; box?: Box }, fallback: Box) => {
    if (working) return;
    const id = nextManualId(draft.manualHolds);
    const add = (box: Box, outlined: Parameters<typeof makeManualHold>[2], message: string) => {
      dispatch({ type: 'add_manual', hold: makeManualHold(id, box, outlined), outlined: Boolean(outlined) });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
      setMode('holds');
      showToast(message);
    };
    if (!canOutline || !outlineKey || !vision.adapter?.outline) {
      add(fallback, null, 'Hold added');
      return;
    }
    setBusy('outlining');
    try {
      const outlined = await vision.adapter.outline(outlineKey, prompt);
      add(outlined.bbox, outlined, `Hold outlined${outlined.color ? ` (${outlined.color.label})` : ''}`);
    } catch (error) {
      const status = error instanceof AnalysisError ? error.status : null;
      add(fallback, null, status === 422 ? 'No outline found there, so a box was added' : `${(error as Error).message} A box was added.`);
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    if (!draft.holdIds.length) {
      showToast('Select at least one hold first');
      return;
    }
    setBusy('saving');
    const now = new Date().toISOString();
    const confirmed = confirmedFromDraft(draft);
    const boxes = draft.holdIds.map((id) => byId.get(id)?.bbox).filter((box): box is Box => Boolean(box));
    try {
      if (editing) {
        const versionId = newId();
        const thumbnail = await makeThumbnail(editing.projectId, versionId, photo, boxes).catch(() => null);
        await saveVersion(db, { id: versionId, projectId: editing.projectId, snapshotId: editing.snapshotId, confirmed, edits: draft.edits, thumbnailPath: thumbnail, now });
        setLeave({ to: 'back' });
      } else {
        const ids = { project: newId(), snapshot: newId(), version: newId() };
        try {
          const photoPath = await storeProjectPhoto(ids.project, photo.uri);
          const thumbnail = await makeThumbnail(ids.project, ids.version, photo, boxes).catch(() => null);
          await createProject(db, {
            ids,
            name: draft.name,
            colorLabel: draft.colorLabel,
            photo: { path: photoPath, name: photo.name, width: photo.width, height: photo.height, synthetic: photo.synthetic },
            thumbnailPath: thumbnail,
            analysis,
            confirmed,
            edits: draft.edits,
            now,
          });
        } catch (error) {
          deleteProjectFiles(ids.project);
          throw error;
        }
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
        setLeave({ to: 'project', id: ids.project });
      }
    } catch (error) {
      setBusy(null);
      Alert.alert('Could not save', (error as Error).message);
    }
  };

  return (
    <View style={styles.screen}>
      <StatusBar style="light" />
      <WallView
        photo={photo}
        scene={{ holds, focusIds: selected, strongIds: selected, faintIds: new Set(nearby.map((hold) => hold.id)), dashedIds: uncertain, badges }}
        focus={{
          box: draft.holdIds.length ? unionBox(draft.holdIds.map((id) => byId.get(id)?.bbox).filter((box): box is Box => Boolean(box)), 0) : (analysis.region ?? null),
          key: 'initial',
          pad: 0.25,
          maxZoom: 4,
        }}
        drawMode={mode === 'add'}
        onTapHold={tapHold}
        onTapBlank={(point) => {
          if (mode === 'add') addHold({ point }, defaultBoxAt(point, analysis));
          else showToast('Long-press blank wall, or use Add hold, to add a hold');
        }}
        onLongPress={(point, hold) => {
          if (hold) tapHold(hold);
          else addHold({ point }, defaultBoxAt(point, analysis));
        }}
        onDrawBox={(box) => addHold({ box }, box)}
        accessibilityLabel={`Wall photo. ${plural(selected.size, 'hold')} selected. Use the hold list to review and change them.`}
      />
      {toast}
      <PhotoTopBar
        left={<GlassIconButton icon="chevron.left" label="Back" onPress={() => router.back()} />}
        center={photo.synthetic ? <SampleTag onPhoto /> : null}
        right={<GlassIconButton icon="list.bullet" label="Hold list" onPress={() => router.push('/hold-list')} />}
      />
      <Sheet maxHeight="50%">
        <View style={styles.countRow}>
          <View style={styles.grow}>
            <AppText variant="action" accessibilityLiveRegion="polite">
              {plural(selected.size, 'hold')} selected
            </AppText>
            <AppText variant="detail" color={colors.text2}>
              {working === 'outlining' ? 'Outlining…' : working === 'refining' ? 'Finding the holds between start and finish…' : hints[mode]}
            </AppText>
          </View>
          <Button title="Undo" icon="arrow.uturn.backward" compact disabled={!draftState.undo.length || working !== null} onPress={() => dispatch({ type: 'undo' })} />
        </View>
        <Segmented
          options={[
            { value: 'holds', label: 'Holds' },
            { value: 'start', label: 'Start' },
            { value: 'finish', label: 'Finish' },
          ]}
          value={mode === 'add' ? null : mode}
          onChange={setMode}
        />
        <View style={styles.row}>
          <Button
            title={mode === 'add' ? 'Adding a hold…' : 'Add hold'}
            icon="plus"
            compact
            grow
            accessibilityState={{ selected: mode === 'add' }}
            onPress={() => setMode(mode === 'add' ? 'holds' : 'add')}
          />
          <Button title="Hold list" icon="list.bullet" compact grow onPress={() => router.push('/hold-list')} />
        </View>
        {note ? <Note>{note}</Note> : null}
        <AppText variant="detailMedium" color={colors.text3}>
          Wall
        </AppText>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} accessibilityRole="radiogroup">
          {WALL_STYLES.map((style) => (
            <Chip key={style} label={capitalise(style)} selected={draft.wallStyle === style} onPress={() => dispatch({ type: 'wall_style', value: style })} />
          ))}
        </ScrollView>
        <View style={styles.row}>
          <Chip
            label="Top-out finish"
            selected={draft.topOut}
            accessibilityLabel={`Top-out finish, ${draft.topOut ? 'on' : 'off'}`}
            onPress={() => dispatch({ type: 'top_out', value: !draft.topOut })}
          />
        </View>
        <Button title={editing ? 'Save changes' : 'Save problem'} variant="primary" busy={working === 'saving'} disabled={working !== null && working !== 'saving'} onPress={save} />
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.night },
  countRow: { flexDirection: 'row', alignItems: 'center', gap: space.gap },
  grow: { flex: 1 },
  row: { flexDirection: 'row', gap: space.gap },
  chips: { gap: 8, paddingRight: space.margin },
});
