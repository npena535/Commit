// Project (DESIGN.md): open on the unobstructed route, a compact line such as "Purple · Overhang ·
// 3 attempts", and "Log attempt" as the primary action. "Give me a hint" and "Show beta" are separate
// and nothing is revealed just because the problem was opened (PRD step 6). Notes, attempts, the cue
// being tested and the climber's own beta live here too.
import * as Haptics from 'expo-haptics';
import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { ActionSheetIOS, Alert, KeyboardAvoidingView, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { cueById } from '@/beta/cues';
import { addNote, type Attempt, deleteAttempt, deleteNote, deleteProject, type Note as SavedNote, openCue, type Status, updateProject } from '@/db/repository';
import { useProject } from '@/db/useProject';
import { sharePhoto, shareProblem } from '@/export/problemExport';
import { newId, projectLine, shortDateTime } from '@/lib/format';
import { deleteProjectFiles, resolveStoredPath } from '@/photos/photos';
import { draftFromConfirmed } from '@/session/draft';
import { holdNumbers } from '@/session/holds';
import { type AnalysisSource, useSession } from '@/session/SessionContext';
import { colors, radius, size, space, type as typeScale } from '@/theme/tokens';
import { AppText } from '@/ui/AppText';
import { Button } from '@/ui/Button';
import { GlassIconButton, PhotoTopBar, Sheet } from '@/ui/Chrome';
import { Divider, Note, SampleTag, Segmented } from '@/ui/Controls';
import { unionBox } from '@/wall/geometry';
import { type Badge, WallView } from '@/wall/WallView';

export default function ProjectScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const db = useSQLiteContext();
  const session = useSession();
  const isFocused = useIsFocused();
  const { project: detail, reload } = useProject(id);
  const [noteDraft, setNoteDraft] = useState('');

  // Back from "Edit holds" without saving: drop the unsaved draft so Scan starts fresh.
  useEffect(() => {
    if (isFocused && session.editing?.projectId === id) session.clear();
    // Only on focus changes; the draft is set just before leaving this screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isFocused]);

  if (detail === undefined) return <View style={styles.screen} />;
  if (detail === null) {
    return (
      <View style={[styles.screen, styles.missing]}>
        <AppText variant="body" color={colors.white}>
          This problem is no longer on this phone.
        </AppText>
        <Button title="Back" variant="onPhoto" onPress={() => router.back()} />
      </View>
    );
  }

  const { project, version, analysis, attempts, notes, climbed, confirmed, holds, myBeta } = detail;
  const numbers = holdNumbers(climbed);
  const boxes = climbed.map((hold) => hold.bbox);
  const badges: Badge[] = [
    ...version.start_hold_ids.map((holdId) => ({ holdId, text: 'S' })),
    ...version.finish_hold_ids.map((holdId) => ({ holdId, text: 'F', offset: version.start_hold_ids.includes(holdId) ? 1 : 0 })),
  ];
  const line = projectLine({ colorLabel: project.color_label, wallStyle: version.wall_style, topOut: version.top_out, attempts: attempts.length });
  const photo = { uri: resolveStoredPath(project.photo_path), width: project.photo_width, height: project.photo_height };
  const pending = openCue(detail.cues);
  const testing = pending ? cueById(pending.cue_id) : null;
  const params = { id: project.id };

  const now = () => new Date().toISOString();
  const run = (task: () => Promise<unknown>) => {
    task()
      .then(reload)
      .catch((error: Error) => Alert.alert('Could not save', error.message));
  };

  const rename = () => {
    Alert.prompt(
      'Rename problem',
      undefined,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Save', onPress: (value?: string) => run(() => updateProject(db, project.id, { name: value ?? '' }, now())) },
      ],
      'plain-text',
      project.name,
    );
  };

  const setStatus = (status: Status) => {
    if (status === project.status) return;
    Haptics.selectionAsync().catch(() => undefined);
    run(() => updateProject(db, project.id, { status }, now()));
  };

  const editHolds = () => {
    const source: AnalysisSource = project.synthetic ? 'sample' : analysis.model.id === 'manual' ? 'manual' : 'server';
    session.startDraft(draftFromConfirmed(version, project.name, project.color_label, version.edits), {
      editing: { projectId: project.id, snapshotId: version.snapshot_id },
      photo: { ...photo, name: project.photo_name, synthetic: project.synthetic },
      analysis,
      source,
    });
    router.push('/check');
  };

  const remove = () => {
    Alert.alert('Delete this problem?', 'Its photo, attempts, notes and beta will be deleted from this phone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          deleteProject(db, project.id)
            .then(() => {
              deleteProjectFiles(project.id);
              router.back();
            })
            .catch((error: Error) => Alert.alert('Could not delete', error.message));
        },
      },
    ]);
  };

  const share = (task: () => Promise<void>) => {
    task().catch((error: Error) => Alert.alert('Could not share', error.message));
  };

  const openMenu = () => {
    const actions: { label: string; run: () => void; destructive?: boolean }[] = [
      { label: 'Rename', run: rename },
      { label: 'Edit holds', run: editHolds },
      { label: myBeta ? 'Record my beta again' : 'Record my beta', run: () => router.push({ pathname: '/project/[id]/record', params }) },
      { label: 'Export problem (JSON)', run: () => share(() => shareProblem(detail)) },
      { label: 'Share photo', run: () => share(() => sharePhoto(detail)) },
      { label: 'Delete problem', run: remove, destructive: true },
    ];
    ActionSheetIOS.showActionSheetWithOptions(
      {
        options: [...actions.map((action) => action.label), 'Cancel'],
        destructiveButtonIndex: actions.findIndex((action) => action.destructive),
        cancelButtonIndex: actions.length,
      },
      (index) => actions[index]?.run(),
    );
  };

  const saveNote = () => {
    const body = noteDraft.trim();
    if (!body) return;
    setNoteDraft('');
    run(() => addNote(db, { id: newId(), projectId: project.id, body, now: now() }));
  };

  const confirmDelete = (title: string, action: () => Promise<void>) => {
    Alert.alert(title, undefined, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => run(action) },
    ]);
  };

  return (
    <KeyboardAvoidingView behavior="padding" style={styles.screen}>
      <StatusBar style="light" />
      <WallView
        photo={photo}
        scene={{ holds, focusIds: confirmed, strongIds: confirmed, hittableIds: confirmed, badges }}
        focus={{ box: boxes.length ? unionBox(boxes, 0) : null, key: version.id, pad: 0.25, maxZoom: 4 }}
        accessibilityLabel={`Wall photo with the ${climbed.length} holds of ${project.name} outlined.`}
      />
      <PhotoTopBar
        left={<GlassIconButton icon="chevron.left" label="Back" onPress={() => router.back()} />}
        center={project.synthetic ? <SampleTag onPhoto /> : null}
        right={<GlassIconButton icon="ellipsis" label="More: rename, edit holds, record beta, export or delete" onPress={openMenu} />}
      />
      <Sheet maxHeight="55%">
        <Pressable accessibilityRole="button" accessibilityHint="Renames the problem" onPress={rename}>
          <AppText variant="display" accessibilityRole="header" numberOfLines={2}>
            {project.name}
          </AppText>
        </Pressable>
        <AppText variant="detail" color={colors.text3}>
          {line}
        </AppText>
        {testing ? (
          <Note>
            Testing next go: <AppText variant="detailMedium">{testing.title}</AppText>. {testing.instruction}
          </Note>
        ) : null}
        <Button title="Log attempt" variant="primary" onPress={() => router.push({ pathname: '/project/[id]/attempt', params })} />
        <View style={styles.row}>
          <Button title="Give me a hint" icon="lightbulb" compact grow onPress={() => router.push({ pathname: '/project/[id]/hint', params })} />
          <Button title="Show beta" icon="figure.climbing" compact grow onPress={() => router.push({ pathname: '/project/[id]/beta', params })} />
        </View>
        {myBeta ? (
          <Button title="My beta" icon="star" variant="plain" compact onPress={() => router.push({ pathname: '/project/[id]/beta', params: { ...params, mine: '1' } })} />
        ) : null}
        <View style={styles.row}>
          <Segmented<Status>
            options={[
              { value: 'trying', label: 'Trying' },
              { value: 'sent', label: 'Sent' },
            ]}
            value={project.status}
            onChange={setStatus}
            style={styles.grow}
          />
          <Button title="Edit holds" icon="hand.tap" compact onPress={editHolds} />
        </View>

        <Divider />
        <AppText variant="detailMedium" color={colors.text3} accessibilityRole="header">
          Notes
        </AppText>
        <View style={styles.row}>
          <TextInput
            value={noteDraft}
            onChangeText={setNoteDraft}
            placeholder="What worked? e.g. Higher right foot"
            placeholderTextColor={colors.text3}
            accessibilityLabel="New note"
            multiline
            style={[styles.input, styles.grow]}
          />
          <Button title="Add" compact disabled={!noteDraft.trim()} onPress={saveNote} />
        </View>
        {notes.map((note) => (
          <NoteRow key={note.id} note={note} onDelete={() => confirmDelete('Delete this note?', () => deleteNote(db, note.id))} />
        ))}

        <Divider />
        <AppText variant="detailMedium" color={colors.text3} accessibilityRole="header">
          Attempts
        </AppText>
        {attempts.length ? null : (
          <AppText variant="detail" color={colors.text3}>
            None yet. Log each go to see what keeps stopping you.
          </AppText>
        )}
        {attempts.map((attempt) => {
          const shown = detail.cues.find((cue) => cue.attempt_id === attempt.id);
          return (
            <AttemptRow
              key={attempt.id}
              attempt={attempt}
              holdNumber={attempt.version_id === version.id && attempt.last_hold_id ? numbers.get(attempt.last_hold_id) : undefined}
              earlierVersion={attempt.version_id !== version.id}
              cue={shown ? (cueById(shown.cue_id)?.title ?? null) : null}
              feedback={shown?.feedback ?? null}
              onDelete={() => confirmDelete('Delete this attempt?', () => deleteAttempt(db, attempt.id))}
            />
          );
        })}
        {notes.length || attempts.length ? (
          <AppText variant="detail" color={colors.text3}>
            Press and hold a note or attempt to delete it.
          </AppText>
        ) : null}
      </Sheet>
    </KeyboardAvoidingView>
  );
}

function NoteRow({ note, onDelete }: { note: SavedNote; onDelete: () => void }) {
  return (
    <Pressable
      onLongPress={onDelete}
      accessibilityLabel={`${note.body}. ${shortDateTime(note.created_at)}`}
      accessibilityActions={[{ name: 'delete', label: 'Delete note' }]}
      onAccessibilityAction={(event) => event.nativeEvent.actionName === 'delete' && onDelete()}
      style={styles.item}
    >
      <AppText variant="body">{note.body}</AppText>
      <AppText variant="detail" color={colors.text3}>
        {shortDateTime(note.created_at)}
      </AppText>
    </Pressable>
  );
}

const FEEDBACK_WORDS = { helped: 'helped', no: "didn't help", skipped: 'not tried' } as const;

function AttemptRow({
  attempt,
  holdNumber,
  earlierVersion,
  cue,
  feedback,
  onDelete,
}: {
  attempt: Attempt;
  holdNumber?: number;
  earlierVersion: boolean;
  cue: string | null;
  feedback: keyof typeof FEEDBACK_WORDS | null;
  onDelete: () => void;
}) {
  const summary =
    attempt.outcome === 'sent' ? 'Sent' : ['Fell', attempt.difficulty, holdNumber ? `last good hold ${holdNumber}` : null].filter(Boolean).join(' · ');
  const meta = [shortDateTime(attempt.created_at), earlierVersion ? 'before the holds were edited' : null].filter(Boolean).join(' · ');
  const cueLine = cue ? `Cue: ${cue}${feedback ? ` (${FEEDBACK_WORDS[feedback]})` : ''}` : null;
  return (
    <Pressable
      onLongPress={onDelete}
      accessibilityLabel={[summary, attempt.note, cueLine, meta].filter(Boolean).join('. ')}
      accessibilityActions={[{ name: 'delete', label: 'Delete attempt' }]}
      onAccessibilityAction={(event) => event.nativeEvent.actionName === 'delete' && onDelete()}
      style={styles.item}
    >
      <AppText variant="action" color={attempt.outcome === 'sent' ? colors.sentText : colors.ink}>
        {summary}
      </AppText>
      {attempt.note ? <AppText variant="body">{attempt.note}</AppText> : null}
      {cueLine ? (
        <AppText variant="detail" color={colors.text2}>
          {cueLine}
        </AppText>
      ) : null}
      <AppText variant="detail" color={colors.text3}>
        {meta}
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.night },
  missing: { alignItems: 'center', justifyContent: 'center', gap: space.gap, padding: space.margin },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.gap },
  grow: { flex: 1 },
  input: {
    ...typeScale.body,
    color: colors.ink,
    minHeight: size.tap,
    maxHeight: 120,
    paddingHorizontal: space.gap,
    paddingTop: 10,
    paddingBottom: 10,
    borderRadius: radius.control,
    borderWidth: size.hairline,
    borderColor: colors.line,
    backgroundColor: colors.paper,
  },
  item: { gap: 2, paddingVertical: 4 },
});
