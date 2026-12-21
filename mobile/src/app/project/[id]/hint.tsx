// Give me a hint (DESIGN.md "Hint"): ask "Where did you get stuck?", let the climber tap the last
// controlled hold and choose what happened, then show one short instruction and one observable result.
// Separate from Show beta (PRD step 6): a hint never reveals the sequence. Closing returns to the
// project screen at the same zoom.
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { CueCard } from '@/beta/CueCard';
import { StuckChoices, StuckWall } from '@/beta/StuckPicker';
import { useCueSession } from '@/beta/useCues';
import { useProject } from '@/db/useProject';
import { colors, space } from '@/theme/tokens';
import { AppText } from '@/ui/AppText';
import { Button } from '@/ui/Button';

export default function HintScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const { project } = useProject(id);
  const cues = useCueSession(project);
  const [lastHoldId, setLastHoldId] = useState<string | null>(null);
  const [difficulty, setDifficulty] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  if (project === undefined) return <View style={styles.screen} />;
  if (project === null) {
    return (
      <View style={[styles.screen, styles.padded, styles.missing]}>
        <AppText variant="body">This problem is no longer on this phone.</AppText>
        <Button title="Close" onPress={() => router.back()} />
      </View>
    );
  }

  const context = { lastHoldId, difficulty, attemptId: null };
  const footer = { paddingBottom: Math.max(insets.bottom, space.margin) };

  const header = (
    <View style={[styles.header, styles.padded]}>
      <View style={styles.grow}>
        <AppText variant="heading" accessibilityRole="header">
          Hint
        </AppText>
        <AppText variant="detail" color={colors.text3} numberOfLines={1}>
          {project.project.name}
        </AppText>
      </View>
      <Button title="Close" variant="plain" compact onPress={() => router.back()} />
    </View>
  );

  if (cues.session) {
    return (
      <View style={styles.screen}>
        {header}
        <ScrollView contentContainerStyle={[styles.form, styles.padded]}>
          <CueCard cue={cues.session.cue} />
          <AppText variant="detail" color={colors.text3}>
            A suggestion from where you got stuck, not a full sequence. Try it, then log the attempt so Commit can ask whether it helped.
          </AppText>
        </ScrollView>
        <View style={[styles.padded, styles.row, footer]}>
          <Button title="Another idea" grow onPress={() => cues.another(context).catch(() => undefined)} />
          <Button title="Done" variant="primary" grow onPress={() => router.back()} />
        </View>
      </View>
    );
  }

  const show = async () => {
    setWorking(true);
    // Let the busy state paint before the planner runs.
    await new Promise((resolve) => setTimeout(resolve, 16));
    try {
      await cues.start(context);
    } finally {
      setWorking(false);
    }
  };

  return (
    <View style={styles.screen}>
      {header}
      <View style={styles.wall}>
        <StuckWall project={project} lastHoldId={lastHoldId} onLastHold={setLastHoldId} />
      </View>
      <ScrollView style={styles.grow} contentContainerStyle={[styles.form, styles.padded]}>
        <StuckChoices project={project} lastHoldId={lastHoldId} onLastHold={setLastHoldId} difficulty={difficulty} onDifficulty={setDifficulty} />
      </ScrollView>
      <View style={[styles.padded, footer]}>
        <Button title="Show a hint" variant="primary" disabled={!difficulty} busy={working} onPress={show} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.paper },
  padded: { paddingHorizontal: space.margin },
  missing: { justifyContent: 'center', gap: space.gap },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.gap, paddingTop: space.margin, paddingBottom: space.gap },
  grow: { flex: 1 },
  row: { flexDirection: 'row', gap: space.gap },
  wall: { height: '42%', backgroundColor: colors.night },
  form: { gap: space.gap, paddingTop: space.gap, paddingBottom: space.margin },
});
