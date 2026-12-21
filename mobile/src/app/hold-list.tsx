// The accessible list alternative to the photo (TECH_STACK.md "Photo editor"; DESIGN.md "Check holds"):
// every selected hold with its position, start/finish state and actions, plus nearby holds to add.
import { router } from 'expo-router';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { plural } from '@/lib/format';
import { uncertainHoldIds } from '@/session/draft';
import { allHolds, describeHold, holdNumbers, orderFromBottom } from '@/session/holds';
import { useSession } from '@/session/SessionContext';
import { colors, space } from '@/theme/tokens';
import { AppText } from '@/ui/AppText';
import { Button } from '@/ui/Button';
import { Chip, Divider } from '@/ui/Controls';
import { positionLabel, unionBox } from '@/wall/geometry';

/** Keep the "not selected" section short enough to scan with VoiceOver. */
const MAX_CANDIDATES = 40;

export default function HoldListScreen() {
  const insets = useSafeAreaInsets();
  const { analysis, draftState, dispatchDraft } = useSession();
  if (!analysis || !draftState) return null;
  const draft = draftState.draft;
  const holds = allHolds(analysis, draft.manualHolds);
  const selectedSet = new Set(draft.holdIds);
  const selected = orderFromBottom(holds.filter((hold) => selectedSet.has(hold.id)));
  const numbers = holdNumbers(selected);
  const source = analysis.problems.find((problem) => problem.id === draft.sourceProblemId) ?? null;
  const uncertain = uncertainHoldIds(analysis, source);
  const area = source ? unionBox([source.bbox], 0.12) : null;
  const candidates = orderFromBottom(
    holds.filter((hold) => {
      if (selectedSet.has(hold.id)) return false;
      if (!area) return true;
      return hold.center.x >= area.x && hold.center.x <= area.x + area.width && hold.center.y >= area.y && hold.center.y <= area.y + area.height;
    }),
  ).slice(0, MAX_CANDIDATES);

  return (
    <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + space.margin }]}>
      <View style={styles.header}>
        <View style={styles.grow}>
          <AppText variant="heading" accessibilityRole="header">
            Holds
          </AppText>
          <AppText variant="detail" color={colors.text3}>
            {plural(selected.length, 'hold')} selected, numbered from the bottom
          </AppText>
        </View>
        <Button title="Done" compact onPress={() => router.back()} />
      </View>

      {selected.length ? null : (
        <AppText variant="body" color={colors.text2}>
          No holds selected yet. Add them from the list below or on the photo.
        </AppText>
      )}

      {selected.map((hold) => {
        const number = numbers.get(hold.id);
        const isStart = draft.startIds.includes(hold.id);
        const isFinish = draft.finishIds.includes(hold.id);
        const label = describeHold(hold as typeof hold & { source?: string }, number, uncertain.has(hold.id));
        return (
          <View key={hold.id} style={styles.item}>
            <AppText variant="body" style={styles.grow}>
              {label}
              {isStart ? ', start' : ''}
              {isFinish ? ', finish' : ''}
            </AppText>
            <View style={styles.actions}>
              <Chip
                label="S"
                selected={isStart}
                accessibilityLabel={`${isStart ? 'Unmark' : 'Mark'} hold ${number} as a start hold`}
                onPress={() => dispatchDraft({ type: 'endpoint', holdId: hold.id, kind: 'start' })}
              />
              <Chip
                label="F"
                selected={isFinish}
                accessibilityLabel={`${isFinish ? 'Unmark' : 'Mark'} hold ${number} as the finish`}
                onPress={() => dispatchDraft({ type: 'endpoint', holdId: hold.id, kind: 'finish' })}
              />
              <Chip label="✕" accessibilityLabel={`Remove hold ${number}`} onPress={() => dispatchDraft({ type: 'toggle', holdId: hold.id })} />
            </View>
          </View>
        );
      })}

      {candidates.length ? (
        <>
          <Divider />
          <AppText variant="detailMedium" color={colors.text3} accessibilityRole="header">
            Not selected{area ? ', near this problem' : ''}
          </AppText>
          {candidates.map((hold) => (
            <View key={hold.id} style={styles.item}>
              <AppText variant="body" color={colors.text2} style={styles.grow}>
                {`Hold, ${positionLabel(hold.center)}${hold.is_volume ? ', volume' : ''}${uncertain.has(hold.id) ? ', uncertain' : ''}`}
              </AppText>
              <Chip label="Add" accessibilityLabel={`Add hold, ${positionLabel(hold.center)}`} onPress={() => dispatchDraft({ type: 'toggle', holdId: hold.id })} />
            </View>
          ))}
        </>
      ) : null}

      <Button title="Undo" icon="arrow.uturn.backward" compact disabled={!draftState.undo.length} onPress={() => dispatchDraft({ type: 'undo' })} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: space.margin, gap: space.gap, backgroundColor: colors.paper },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.gap },
  grow: { flex: 1 },
  item: { flexDirection: 'row', alignItems: 'center', gap: space.gap, minHeight: 44 },
  actions: { flexDirection: 'row', gap: 6 },
});
