// A cue as DESIGN.md "Hint" shows it: one short instruction and one observable result. The technique
// name is underlined and opens a plain-language explanation.
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { colors, radius, space } from '@/theme/tokens';
import { AppText } from '@/ui/AppText';

import type { Cue } from './cues';

export function CueCard({ cue, kicker }: { cue: Cue; kicker?: string }) {
  const [open, setOpen] = useState(false);
  const index = cue.title.toLowerCase().indexOf(cue.technique.toLowerCase());
  const before = index >= 0 ? cue.title.slice(0, index) : `${cue.title} `;
  const word = index >= 0 ? cue.title.slice(index, index + cue.technique.length) : `(${cue.technique})`;
  const after = index >= 0 ? cue.title.slice(index + cue.technique.length) : '';

  return (
    <View style={styles.card} accessibilityLiveRegion="polite">
      {kicker ? (
        <AppText variant="detailMedium" color={colors.text2}>
          {kicker}
        </AppText>
      ) : null}
      <AppText variant="heading" accessibilityRole="header">
        {before}
        <AppText
          variant="heading"
          style={styles.technique}
          onPress={() => setOpen((value) => !value)}
          accessibilityRole="button"
          accessibilityLabel={`${cue.technique}: ${open ? 'hide' : 'what is it?'}`}
          suppressHighlighting={false}
        >
          {word}
        </AppText>
        {after}
      </AppText>
      <AppText variant="body">{cue.instruction}</AppText>
      <AppText variant="body" color={colors.text2}>
        {cue.check}
      </AppText>
      {open ? (
        <Pressable onPress={() => setOpen(false)} accessibilityRole="button" accessibilityHint="Hides the explanation" style={styles.explanation}>
          <AppText variant="detail" color={colors.text2}>
            {cue.explanation}
          </AppText>
        </Pressable>
      ) : (
        <AppText variant="detail" color={colors.text3}>
          Tap the underlined words to learn the technique.
        </AppText>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: 8 },
  technique: { textDecorationLine: 'underline' },
  explanation: { backgroundColor: colors.surface, borderRadius: radius.control, padding: space.gap },
});
