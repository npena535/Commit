// "Where did you get stuck?" (DESIGN.md "Hint"): tap the last hold you controlled, on the photo or in a
// numbered list for VoiceOver, then say what happened. Shared by Log attempt and Give me a hint.
import * as Haptics from 'expo-haptics';
import { ScrollView, StyleSheet, View } from 'react-native';

import { DIFFICULTIES } from '@/db/repository';
import type { LoadedProject } from '@/db/useProject';
import { resolveStoredPath } from '@/photos/photos';
import { describeHold, holdNumbers, orderFromBottom } from '@/session/holds';
import { colors, space } from '@/theme/tokens';
import { AppText } from '@/ui/AppText';
import { Chip } from '@/ui/Controls';
import { unionBox } from '@/wall/geometry';
import { type Badge, WallView } from '@/wall/WallView';

function endpointBadges(project: LoadedProject, lastHoldId: string | null): Badge[] {
  const { start_hold_ids: starts, finish_hold_ids: finishes } = project.version;
  const count = (id: string) => Number(starts.includes(id)) + Number(finishes.includes(id));
  return [
    ...starts.map((holdId) => ({ holdId, text: 'S' })),
    ...finishes.map((holdId) => ({ holdId, text: 'F', offset: starts.includes(holdId) ? 1 : 0 })),
    ...(lastHoldId ? [{ holdId: lastHoldId, text: 'Last', tone: 'pink' as const, offset: count(lastHoldId) }] : []),
  ];
}

const select = (setter: (id: string | null) => void, current: string | null, id: string) => {
  setter(current === id ? null : id);
  Haptics.selectionAsync().catch(() => undefined);
};

/** The problem's holds on the photo; tap one to mark it as the last you controlled. */
export function StuckWall({ project, lastHoldId, onLastHold }: { project: LoadedProject; lastHoldId: string | null; onLastHold: (id: string | null) => void }) {
  const { project: row, version, climbed, confirmed } = project;
  return (
    <WallView
      photo={{ uri: resolveStoredPath(row.photo_path), width: row.photo_width, height: row.photo_height }}
      scene={{ holds: climbed, focusIds: confirmed, strongIds: confirmed, hittableIds: confirmed, badges: endpointBadges(project, lastHoldId) }}
      focus={{ box: climbed.length ? unionBox(climbed.map((hold) => hold.bbox), 0) : null, key: version.id, pad: 0.15, maxZoom: 4 }}
      onTapHold={(hold) => select(onLastHold, lastHoldId, hold.id)}
      accessibilityLabel="Wall photo. Choose the last hold you controlled from the numbered list below."
    />
  );
}

/** Numbered holds (1 = lowest) and what happened. */
export function StuckChoices({
  project,
  lastHoldId,
  onLastHold,
  difficulty,
  onDifficulty,
}: {
  project: LoadedProject;
  lastHoldId: string | null;
  onLastHold: (id: string | null) => void;
  difficulty: string | null;
  onDifficulty: (value: string | null) => void;
}) {
  const ordered = orderFromBottom(project.climbed);
  const numbers = holdNumbers(ordered);
  return (
    <View style={styles.group}>
      <AppText variant="body" color={colors.text2}>
        Where did you get stuck? Tap the last hold you controlled.
      </AppText>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} accessibilityRole="radiogroup">
        {ordered.map((hold) => {
          const number = numbers.get(hold.id);
          return (
            <Chip
              key={hold.id}
              label={String(number)}
              selected={lastHoldId === hold.id}
              accessibilityLabel={describeHold(hold, number)}
              onPress={() => select(onLastHold, lastHoldId, hold.id)}
            />
          );
        })}
      </ScrollView>
      <AppText variant="detailMedium" color={colors.text3} accessibilityRole="header">
        What happened?
      </AppText>
      <View style={styles.wrap} accessibilityRole="radiogroup">
        {DIFFICULTIES.map((item) => (
          <Chip key={item} label={item} selected={difficulty === item} onPress={() => onDifficulty(difficulty === item ? null : item)} />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: space.gap },
  chips: { gap: 8, paddingRight: space.margin },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
