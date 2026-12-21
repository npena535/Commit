import type { SFSymbol } from 'expo-symbols';
import { ActivityIndicator, Pressable, type PressableProps, StyleSheet, View } from 'react-native';

import { colors, radius, size, space } from '@/theme/tokens';

import { AppText } from './AppText';
import { Icon } from './Icon';

type Variant = 'primary' | 'secondary' | 'onPhoto' | 'plain';

export interface ButtonProps extends Omit<PressableProps, 'children' | 'style'> {
  title: string;
  variant?: Variant;
  icon?: SFSymbol;
  busy?: boolean;
  compact?: boolean;
  /** Stretch to fill a row. */
  grow?: boolean;
}

const palette: Record<Variant, { background: string; pressed: string; text: string; border?: string }> = {
  // Solid white on solid pink: about 4.55:1, so never translucent (DESIGN.md).
  primary: { background: colors.commit, pressed: colors.commitPressed, text: colors.white },
  secondary: { background: colors.paper, pressed: colors.surface, text: colors.ink, border: colors.line },
  onPhoto: { background: colors.nightGlass, pressed: 'rgba(10, 10, 10, 0.75)', text: colors.white, border: colors.hairlineOnPhoto },
  plain: { background: 'transparent', pressed: colors.surface, text: colors.ink },
};

export function Button({ title, variant = 'secondary', icon, busy = false, compact = false, grow = false, disabled, ...props }: ButtonProps) {
  const colours = palette[variant];
  const inactive = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: Boolean(inactive), busy }}
      disabled={inactive}
      hitSlop={compact ? 6 : 0}
      style={({ pressed }) => [
        styles.base,
        {
          minHeight: compact ? size.tap : size.primaryButton,
          backgroundColor: pressed ? colours.pressed : colours.background,
          borderColor: colours.border ?? 'transparent',
          borderWidth: colours.border ? size.hairline : 0,
          paddingHorizontal: compact ? space.gap : space.margin,
        },
        grow && styles.grow,
        inactive && variant !== 'primary' && styles.disabled,
        inactive && variant === 'primary' && styles.primaryDisabled,
      ]}
      {...props}
    >
      <View style={styles.row}>
        {busy ? <ActivityIndicator color={colours.text} /> : icon ? <Icon name={icon} size={compact ? 17 : 19} color={colours.text} /> : null}
        <AppText variant="action" color={inactive && variant === 'primary' ? colors.text2 : colours.text} numberOfLines={1}>
          {title}
        </AppText>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: { borderRadius: radius.control, alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  grow: { flex: 1 },
  disabled: { opacity: 0.45 },
  // A disabled primary turns neutral instead of pale pink, keeping its text legible.
  primaryDisabled: { backgroundColor: colors.surface },
});
