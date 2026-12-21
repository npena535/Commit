import { Geist_400Regular } from '@expo-google-fonts/geist/400Regular';
import { Geist_500Medium } from '@expo-google-fonts/geist/500Medium';
import { Geist_700Bold } from '@expo-google-fonts/geist/700Bold';
import { useFonts } from 'expo-font';
import { type ErrorBoundaryProps, Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { SQLiteProvider } from 'expo-sqlite';
import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { migrate } from '@/db/repository';
import { SessionProvider } from '@/session/SessionContext';
import { colors, fonts, space } from '@/theme/tokens';
import { AppText } from '@/ui/AppText';
import { Button } from '@/ui/Button';
import { VisionProvider } from '@/vision/VisionContext';

SplashScreen.preventAutoHideAsync().catch(() => undefined);

const headerTitleStyle = { fontFamily: fonts.medium, fontSize: 17, color: colors.ink };

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    [fonts.regular]: Geist_400Regular,
    [fonts.medium]: Geist_500Medium,
    [fonts.bold]: Geist_700Bold,
  });

  useEffect(() => {
    if (fontsLoaded || fontError) SplashScreen.hideAsync().catch(() => undefined);
  }, [fontsLoaded, fontError]);

  if (!fontsLoaded && !fontError) return null;

  return (
    <GestureHandlerRootView style={styles.root}>
      <SQLiteProvider databaseName="commit.db" onInit={migrate}>
        <VisionProvider>
          <SessionProvider>
            <Stack
              screenOptions={{
                headerShown: false,
                contentStyle: { backgroundColor: colors.paper },
                headerTitleStyle,
                headerTintColor: colors.ink,
                headerShadowVisible: false,
                headerStyle: { backgroundColor: colors.paper },
              }}
            >
              <Stack.Screen name="index" options={{ contentStyle: { backgroundColor: colors.night } }} />
              <Stack.Screen name="pick" options={{ contentStyle: { backgroundColor: colors.night } }} />
              <Stack.Screen name="check" options={{ contentStyle: { backgroundColor: colors.night } }} />
              <Stack.Screen name="hold-list" options={{ presentation: 'formSheet', sheetAllowedDetents: [0.6, 1], sheetGrabberVisible: true, headerShown: false }} />
              <Stack.Screen name="projects" options={{ headerShown: true, title: 'Projects', headerBackTitle: 'Scan' }} />
              <Stack.Screen name="project/[id]/index" options={{ contentStyle: { backgroundColor: colors.night } }} />
              <Stack.Screen name="project/[id]/attempt" options={{ presentation: 'modal' }} />
              <Stack.Screen name="project/[id]/hint" options={{ presentation: 'modal' }} />
              <Stack.Screen name="project/[id]/beta" options={{ contentStyle: { backgroundColor: colors.night } }} />
              <Stack.Screen name="project/[id]/record" options={{ contentStyle: { backgroundColor: colors.night } }} />
              <Stack.Screen name="settings" options={{ presentation: 'formSheet', sheetAllowedDetents: [0.75, 1], sheetGrabberVisible: true }} />
            </Stack>
          </SessionProvider>
        </VisionProvider>
      </SQLiteProvider>
    </GestureHandlerRootView>
  );
}

// Shown instead of a blank screen if a screen throws while rendering. Saved problems are in SQLite
// and are not affected; "Try again" re-renders the screen that failed.
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  return (
    <View style={styles.error}>
      <AppText variant="heading" accessibilityRole="header">
        Something went wrong
      </AppText>
      <AppText variant="body">Your saved problems are still on this phone.</AppText>
      <AppText variant="detail" color={colors.text3} selectable>
        {error.message}
      </AppText>
      <Button title="Try again" variant="primary" onPress={() => void retry()} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.night },
  error: { flex: 1, justifyContent: 'center', gap: space.gap, padding: space.margin, backgroundColor: colors.paper },
});
