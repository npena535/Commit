import { type SFSymbol, SymbolView } from 'expo-symbols';
import type { ColorValue } from 'react-native';

/** An SF Symbol. Decorative: the control that holds it carries the spoken label. */
export function Icon({ name, size = 22, color }: { name: SFSymbol; size?: number; color: ColorValue }) {
  return <SymbolView name={name} size={size} tintColor={color} accessible={false} importantForAccessibility="no" />;
}
