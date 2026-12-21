import { StyleSheet, Text, type TextProps } from 'react-native';

import { colors, type as typeScale, type TypeVariant } from '@/theme/tokens';

export interface AppTextProps extends TextProps {
  variant?: TypeVariant;
  color?: string;
}

/** Geist text in one of the DESIGN.md styles. Scales with the iOS text size setting. */
export function AppText({ variant = 'body', color = colors.ink, style, ...props }: AppTextProps) {
  return <Text {...props} style={[typeScale[variant], { color }, style]} />;
}

export const textStyles = StyleSheet.create({
  center: { textAlign: 'center' },
});
