// Chips, a segmented control, status tags and notes (DESIGN.md "Visual system").
import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { colors, radius, size, space } from '@/theme/tokens';

import { AppText } from './AppText';

export function Chip({
  label,
  selected = false,
  onPress,
  swatch,
  count,
  dashed = false,
  accessibilityLabel,
}: {
  label: string;
  selected?: boolean;
  onPress: () => void;
  /** Route colour as rgb(...). Shown as a dot; never used for the chip itself. */
  swatch?: string;
  count?: number;
  /** Uncertain proposal. */
  dashed?: boolean;
  accessibilityLabel?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={accessibilityLabel ?? label}
      onPress={onPress}
      style={({ pressed }) => [
        styles.chip,
        selected ? styles.chipSelected : pressed && styles.chipPressed,
        dashed && !selected && styles.chipDashed,
      ]}
    >
      {swatch ? <View style={[styles.swatch, { backgroundColor: swatch }]} /> : null}
      <AppText variant="detailMedium" color={selected ? colors.white : colors.ink}>
        {label}
      </AppText>
      {count !== undefined ? (
        <AppText variant="detail" color={selected ? colors.line : colors.text3}>
          {count}
        </AppText>
      ) : null}
    </Pressable>
  );
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  style,
}: {
  options: { value: T; label: string }[];
  value: T | null;
  onChange: (value: T) => void;
  style?: ViewStyle;
}) {
  return (
    <View accessibilityRole="radiogroup" style={[styles.track, style]}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected }}
            accessibilityLabel={option.label}
            onPress={() => onChange(option.value)}
            style={[styles.segment, selected && styles.segmentSelected]}
          >
            <AppText variant="detailMedium" color={selected ? colors.ink : colors.text2}>
              {option.label}
            </AppText>
          </Pressable>
        );
      })}
    </View>
  );
}

export function StatusTag({ status }: { status: 'trying' | 'sent' }) {
  const sent = status === 'sent';
  return (
    <View style={[styles.tag, { backgroundColor: sent ? colors.sentBackground : colors.surface }]}>
      <AppText variant="detailMedium" color={sent ? colors.sentText : colors.text2}>
        {sent ? 'Sent' : 'Trying'}
      </AppText>
    </View>
  );
}

/** Marks sample data in development (PRD Milestone 1: label it clearly). */
export function SampleTag({ onPhoto = false }: { onPhoto?: boolean }) {
  return (
    <View
      accessibilityLabel="Sample data: a synthetic wall, not a photo"
      style={[styles.tag, onPhoto ? styles.sampleOnPhoto : { backgroundColor: colors.surface }]}
    >
      <AppText variant="detailMedium" color={onPhoto ? colors.white : colors.text2}>
        Sample · synthetic wall
      </AppText>
    </View>
  );
}

export function Note({ children, style }: { children: React.ReactNode; style?: ViewStyle }) {
  return (
    <View style={[styles.note, style]}>
      <AppText variant="detail" color={colors.text2}>
        {children}
      </AppText>
    </View>
  );
}

export function Divider() {
  return <View style={styles.divider} />;
}

const styles = StyleSheet.create({
  chip: {
    minHeight: size.tap,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    borderRadius: radius.control,
    borderWidth: size.hairline,
    borderColor: colors.line,
    backgroundColor: colors.paper,
  },
  chipPressed: { backgroundColor: colors.surface },
  chipSelected: { backgroundColor: colors.ink, borderColor: colors.ink },
  chipDashed: { borderStyle: 'dashed', borderColor: colors.text3 },
  swatch: { width: 12, height: 12, borderRadius: 6, borderWidth: 1, borderColor: 'rgba(0,0,0,0.25)' },
  track: { flexDirection: 'row', backgroundColor: colors.surface, borderRadius: radius.control, padding: 3, gap: 3 },
  segment: { flex: 1, minHeight: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
  segmentSelected: { backgroundColor: colors.paper, borderWidth: size.hairline, borderColor: colors.line },
  tag: { alignSelf: 'flex-start', paddingHorizontal: 6, paddingVertical: 1, borderRadius: radius.tag },
  sampleOnPhoto: { backgroundColor: colors.nightGlass, borderWidth: size.hairline, borderColor: colors.hairlineOnPhoto },
  note: { backgroundColor: colors.surface, borderRadius: radius.control, paddingHorizontal: space.gap, paddingVertical: 10 },
  divider: { height: size.hairline, backgroundColor: colors.line },
});
