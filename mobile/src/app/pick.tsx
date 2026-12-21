// Pick a problem (DESIGN.md): "Which one are you climbing?" Tap any hold or choose a labelled proposal
// such as "Purple · left". The selected problem is outlined and everything else dimmed, colours kept.
import { Redirect, router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { climbingHoldIds, draftFromProblem, problemForHold, proposals, uncertainHoldIds } from '@/session/draft';
import { useSession } from '@/session/SessionContext';
import { colors, space } from '@/theme/tokens';
import { AppText } from '@/ui/AppText';
import { Button } from '@/ui/Button';
import { GlassIconButton, PhotoTopBar, Sheet, useToast } from '@/ui/Chrome';
import { Chip, Note, SampleTag } from '@/ui/Controls';
import { plural } from '@/lib/format';
import { WallView } from '@/wall/WallView';

/** Above this, a whole-photo scan suggests framing (vision/README.md: framing found 4–41% more holds). */
const BUSY_WALL_HOLDS = 120;

export default function PickScreen() {
  const session = useSession();
  const { analysis, photo } = session;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [toast, showToast] = useToast();

  const peopleWarning = analysis?.warnings?.some((text) => /(person was|people were) found in the photo/.test(text)) ?? false;
  useEffect(() => {
    if (peopleWarning) showToast("Climbers were left out. Holds behind them can't be found.");
    // Once per analysis.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysis]);

  if (!analysis || !photo) return <Redirect href="/" />;

  const list = proposals(analysis);
  const selected = analysis.problems.find((problem) => problem.id === selectedId) ?? null;
  const holdCount = (id: string) => climbingHoldIds(analysis.problems.find((problem) => problem.id === id)!, analysis).length;

  let detail = 'Tap any hold, or choose below.';
  if (selected) detail = `${selected.display_name} · ${plural(holdCount(selected.id), 'hold')}`;
  else if (!analysis.holds.length) detail = 'No holds found. Mark them yourself.';
  else if (!list.length) detail = 'No clear groups found. Mark the holds yourself; detected holds can be tapped to add.';
  else if (analysis.problems.length > list.length) detail += ` ${plural(analysis.problems.length - list.length, 'lone hold')} not grouped.`;

  let note: string | null = null;
  if (selected?.needs_start_finish) note = `Another ${selected.color_label} line may share these holds. You'll mark the start and finish next.`;
  else if (selected && holdCount(selected.id) < 2) note = 'Only one hold found here. Add the rest on the next screen.';
  else if (!selected && !analysis.region && analysis.holds.length >= BUSY_WALL_HOLDS) note = 'Busy wall. To catch small holds, go back and frame just your problem.';

  const members = new Set(selected?.hold_ids ?? []);
  const scene = selected
    ? { holds: analysis.holds, focusIds: members, strongIds: members, dashedIds: new Set(selected.ambiguous_hold_ids) }
    : { holds: analysis.holds, faintIds: new Set(analysis.holds.map((hold) => hold.id)), dashedIds: uncertainHoldIds(analysis) };

  const checkHolds = () => {
    if (!selected) return;
    session.startDraft(draftFromProblem(selected));
    router.push('/check');
  };

  const markManually = () => {
    session.startDraft(draftFromProblem(null));
    router.push('/check');
  };

  return (
    <View style={styles.screen}>
      <StatusBar style="light" />
      <WallView
        photo={photo}
        scene={scene}
        focus={
          selected
            ? { box: selected.bbox, key: selected.id, pad: 0.3, maxZoom: 3.5, animate: true }
            : { box: analysis.region ?? null, key: 'all', pad: 0.03, maxZoom: 6, animate: true }
        }
        onTapHold={(hold) => {
          const problem = problemForHold(analysis, hold.id);
          if (problem) setSelectedId(problem.id);
          else showToast("That hold isn't in a proposal. Use Mark holds myself to add it.");
        }}
        onTapBlank={() => setSelectedId(null)}
        accessibilityLabel={`Wall photo with ${plural(analysis.holds.length, 'detected hold')}. Choose a problem from the list below.`}
      />
      {toast}
      <PhotoTopBar
        left={<GlassIconButton icon="chevron.left" label="Back to the photo" onPress={() => router.back()} />}
        center={photo.synthetic ? <SampleTag onPhoto /> : null}
      />
      <Sheet maxHeight="48%">
        <AppText variant="heading" accessibilityRole="header">
          Which one are you climbing?
        </AppText>
        <AppText variant="detail" color={colors.text2} accessibilityLiveRegion="polite">
          {detail}
        </AppText>
        {list.length ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} accessibilityRole="list">
            {list.map((problem) => (
              <Chip
                key={problem.id}
                label={problem.display_name}
                swatch={`rgb(${problem.color_rgb.join(',')})`}
                count={holdCount(problem.id)}
                dashed={problem.needs_start_finish}
                selected={problem.id === selectedId}
                accessibilityLabel={`${problem.display_name}, ${plural(holdCount(problem.id), 'hold')}${problem.needs_start_finish ? ', may share holds with another line' : ''}`}
                onPress={() => setSelectedId(problem.id === selectedId ? null : problem.id)}
              />
            ))}
          </ScrollView>
        ) : null}
        {note ? <Note>{note}</Note> : null}
        <View style={styles.actions}>
          <Button title="Mark holds myself" onPress={markManually} grow />
          <Button title="Check holds" variant="primary" onPress={checkHolds} disabled={!selected} grow />
        </View>
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.night },
  chips: { gap: 8, paddingRight: space.margin },
  actions: { flexDirection: 'row', gap: space.gap },
});
