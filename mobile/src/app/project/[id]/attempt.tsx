// Log attempt (PRD "The first session", step 7): sent or fell; if fell, tap the last controlled hold
// and say what happened, then get one cue to test. If the last go ended with a cue, ask whether it
// helped. Logging a send never shows beta.
import * as Haptics from 'expo-haptics';
import { router, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useState } from 'react';
import { Alert, KeyboardAvoidingView, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { CueCard } from '@/beta/CueCard';
import { cueById } from '@/beta/cues';
import { StuckChoices, StuckWall } from '@/beta/StuckPicker';
import { useCueSession } from '@/beta/useCues';
import { addAttempt, answerCue, type CueFeedback, openCue, type Outcome } from '@/db/repository';
import { useProject } from '@/db/useProject';
import { newId } from '@/lib/format';
import { colors, radius, size, space, type as typeScale } from '@/theme/tokens';
import { AppText } from '@/ui/AppText';
import { Button } from '@/ui/Button';
import { Chip, Segmented } from '@/ui/Controls';

const FEEDBACK: { value: CueFeedback; label: string }[] = [
  { value: 'helped', label: 'It helped' },
  { value: 'no', label: "Didn't help" },
  { value: 'skipped', label: "Didn't try it" },
];

export default function AttemptScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const { project } = useProject(id);
  const cues = useCueSession(project);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [lastHoldId, setLastHoldId] = useState<string | null>(null);
  const [difficulty, setDifficulty] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<CueFeedback | null>(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [attemptId, setAttemptId] = useState<string | null>(null);

  if (project === undefined) return <View style={styles.screen} />;
  if (project === null) {
    return (
      <View style={[styles.screen, styles.padded, styles.missing]}>
        <AppText variant="body">This problem is no longer on this phone.</AppText>
        <Button title="Close" onPress={() => router.back()} />
      </View>
    );
  }

  const fell = outcome === 'fell';
  const pending = openCue(project.cues);
  const pendingCue = pending ? cueById(pending.cue_id) : null;
  const footer = { paddingBottom: Math.max(insets.bottom, space.margin) };

  // After a fall: one cue to test on the next go.
  if (cues.session && attemptId) {
    const context = { lastHoldId, difficulty, attemptId };
    return (
      <View style={styles.screen}>
        <ScrollView contentContainerStyle={[styles.form, styles.padded, styles.top]}>
          <AppText variant="detail" color={colors.text3}>
            Attempt saved. Something to test on your next go:
          </AppText>
          <CueCard cue={cues.session.cue} />
          <AppText variant="detail" color={colors.text3}>
            A suggestion from where you got stuck and what happened. The photo can’t show hold shape, so trust what you feel.
          </AppText>
        </ScrollView>
        <View style={[styles.padded, styles.row, footer]}>
          <Button title="Another idea" grow onPress={() => cues.another(context).catch(() => undefined)} />
          <Button title="Done" variant="primary" grow onPress={() => router.back()} />
        </View>
      </View>
    );
  }

  const save = async () => {
    if (!outcome) return;
    setSaving(true);
    const now = new Date().toISOString();
    const newAttemptId = newId();
    try {
      await addAttempt(db, {
        id: newAttemptId,
        projectId: project.project.id,
        versionId: project.version.id,
        outcome,
        difficulty: fell ? difficulty : null,
        lastHoldId: fell ? lastHoldId : null,
        note,
        now,
      });
      if (pending && feedback) await answerCue(db, pending.id, feedback, now);
      if (fell) {
        Haptics.selectionAsync().catch(() => undefined);
        setAttemptId(newAttemptId);
        await cues.start({ lastHoldId, difficulty, attemptId: newAttemptId });
        setSaving(false);
      } else {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
        router.back();
      }
    } catch (error) {
      setSaving(false);
      Alert.alert('Could not save', (error as Error).message);
    }
  };

  return (
    <KeyboardAvoidingView behavior="padding" style={styles.screen}>
      <View style={[styles.header, styles.padded]}>
        <View style={styles.grow}>
          <AppText variant="heading" accessibilityRole="header">
            Log attempt
          </AppText>
          <AppText variant="detail" color={colors.text3} numberOfLines={1}>
            {project.project.name}
          </AppText>
        </View>
        <Button title="Cancel" variant="plain" compact onPress={() => router.back()} />
      </View>
      <View style={styles.padded}>
        <Segmented<Outcome>
          options={[
            { value: 'fell', label: 'Fell off' },
            { value: 'sent', label: 'Sent it' },
          ]}
          value={outcome}
          onChange={setOutcome}
        />
      </View>

      {fell ? (
        <View style={styles.wall}>
          <StuckWall project={project} lastHoldId={lastHoldId} onLastHold={setLastHoldId} />
        </View>
      ) : null}

      <ScrollView style={styles.grow} contentContainerStyle={[styles.form, styles.padded]} keyboardShouldPersistTaps="handled">
        {pendingCue ? (
          <View style={styles.group}>
            <AppText variant="body" color={colors.text2}>
              Last time you were going to try: <AppText variant="action">{pendingCue.title}</AppText>. Did it help?
            </AppText>
            <View style={styles.wrap} accessibilityRole="radiogroup">
              {FEEDBACK.map((item) => (
                <Chip key={item.value} label={item.label} selected={feedback === item.value} onPress={() => setFeedback(feedback === item.value ? null : item.value)} />
              ))}
            </View>
          </View>
        ) : null}
        {fell ? (
          <StuckChoices project={project} lastHoldId={lastHoldId} onLastHold={setLastHoldId} difficulty={difficulty} onDifficulty={setDifficulty} />
        ) : null}
        {outcome === 'sent' ? (
          <AppText variant="body" color={colors.text2}>
            Nice. Saving marks this problem Sent.
          </AppText>
        ) : null}
        {outcome ? (
          <TextInput
            value={note}
            onChangeText={setNote}
            placeholder={fell ? 'Anything to try next time? (optional)' : 'What made it go? (optional)'}
            placeholderTextColor={colors.text3}
            accessibilityLabel="Note"
            multiline
            style={styles.input}
          />
        ) : (
          <AppText variant="body" color={colors.text2}>
            How did it go?
          </AppText>
        )}
      </ScrollView>

      <View style={[styles.padded, footer]}>
        <Button title={fell ? 'Save and get a cue' : 'Save attempt'} variant="primary" disabled={!outcome} busy={saving} onPress={save} />
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.paper },
  padded: { paddingHorizontal: space.margin },
  missing: { justifyContent: 'center', gap: space.gap },
  top: { paddingTop: space.margin },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.gap, paddingTop: space.margin, paddingBottom: space.gap },
  grow: { flex: 1 },
  row: { flexDirection: 'row', gap: space.gap },
  group: { gap: 8 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  wall: { height: '38%', marginTop: space.gap, backgroundColor: colors.night },
  form: { gap: space.gap, paddingTop: space.gap, paddingBottom: space.margin },
  input: {
    ...typeScale.body,
    color: colors.ink,
    minHeight: 88,
    paddingHorizontal: space.gap,
    paddingTop: 10,
    paddingBottom: 10,
    borderRadius: radius.control,
    borderWidth: size.hairline,
    borderColor: colors.line,
    backgroundColor: colors.paper,
    textAlignVertical: 'top',
  },
});
