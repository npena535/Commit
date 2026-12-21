// Screen chrome: translucent controls over the photo, the bottom sheet and a short-lived toast.
import { BlurView } from 'expo-blur';
import type { SFSymbol } from 'expo-symbols';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Pressable, ScrollView, StyleSheet, View, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors, radius, size, space } from '@/theme/tokens';

import { AppText } from './AppText';
import { Icon } from './Icon';

/** A round control floating over the photo: translucent Night with a blur and a faint white hairline. */
export function GlassIconButton({ icon, label, onPress }: { icon: SFSymbol; label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={4} style={({ pressed }) => [styles.glass, pressed && styles.glassPressed]}>
      <BlurView tint="systemThinMaterialDark" intensity={60} style={StyleSheet.absoluteFill} />
      <Icon name={icon} size={18} color={colors.white} />
    </Pressable>
  );
}

/** Top row over the photo, below the status bar. */
export function PhotoTopBar({ left, center, right }: { left?: ReactNode; center?: ReactNode; right?: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <View pointerEvents="box-none" style={[styles.topBar, { paddingTop: insets.top + 6 }]}>
      <View style={styles.topSide}>{left}</View>
      <View pointerEvents="box-none" style={styles.topCenter}>
        {center}
      </View>
      <View style={[styles.topSide, styles.topRight]}>{right}</View>
    </View>
  );
}

/** The light sheet under the photo. Scrolls when large text makes it taller than its space. */
export function Sheet({ children, maxHeight, style }: { children: ReactNode; maxHeight?: number | `${number}%`; style?: ViewStyle }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.sheet, maxHeight !== undefined && { maxHeight }, style]}>
      <ScrollView
        bounces={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.sheetContent, { paddingBottom: Math.max(insets.bottom, space.margin) }]}
      >
        {children}
      </ScrollView>
    </View>
  );
}

/** A message that appears over the photo for a few seconds and is also read by VoiceOver. */
export function useToast(): [ReactNode, (message: string) => void] {
  const [message, setMessage] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const show = (text: string) => {
    setMessage(text);
    AccessibilityInfo.announceForAccessibility(text);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setMessage(null), 2800);
  };
  const element = message ? (
    <View pointerEvents="none" style={styles.toastWrap}>
      <View style={styles.toast}>
        <AppText variant="detail" color={colors.white}>
          {message}
        </AppText>
      </View>
    </View>
  ) : null;
  return [element, show];
}

const styles = StyleSheet.create({
  glass: {
    width: size.tap,
    height: size.tap,
    borderRadius: size.tap / 2,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.nightGlass,
    borderWidth: size.hairline,
    borderColor: colors.hairlineOnPhoto,
  },
  glassPressed: { backgroundColor: 'rgba(10, 10, 10, 0.8)' },
  topBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.gap,
  },
  topSide: { minWidth: size.tap, flexDirection: 'row', gap: 8 },
  topRight: { justifyContent: 'flex-end' },
  topCenter: { flex: 1, alignItems: 'center' },
  sheet: {
    backgroundColor: colors.paper,
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    borderTopWidth: size.hairline,
    borderColor: colors.line,
    marginTop: -radius.sheet,
  },
  sheetContent: { paddingHorizontal: space.margin, paddingTop: space.margin, gap: space.gap },
  toastWrap: { position: 'absolute', left: space.margin, right: space.margin, top: '42%', alignItems: 'center' },
  toast: {
    backgroundColor: 'rgba(10, 10, 10, 0.86)',
    borderRadius: radius.control,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderWidth: size.hairline,
    borderColor: colors.hairlineOnPhoto,
  },
});
