// Analysis settings: which computer finds the holds, a connection test, and the photo-sending
// permission. Development only: the vision server is `./demo.sh --lan` on the same Wi-Fi.
import { router } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors, radius, size, space, type as typeScale } from '@/theme/tokens';
import { AppText } from '@/ui/AppText';
import { Button } from '@/ui/Button';
import { Divider, Note } from '@/ui/Controls';
import { createHttpAdapter } from '@/vision/http';
import { normalizeServerUrl } from '@/vision/serverUrl';
import { hostLabel, useVision } from '@/vision/VisionContext';

type Check = { state: 'idle' } | { state: 'checking' } | { state: 'ok'; message: string } | { state: 'failed'; message: string };

export default function SettingsScreen() {
  const insets = useSafeAreaInsets();
  const vision = useVision();
  const [address, setAddress] = useState(vision.custom && vision.serverUrl ? vision.serverUrl : '');
  const [error, setError] = useState<string | null>(null);
  const [check, setCheck] = useState<Check>({ state: 'idle' });

  const saveAddress = async () => {
    try {
      const url = normalizeServerUrl(address);
      setError(null);
      setAddress(url);
      await vision.setServerUrl(url);
      setCheck({ state: 'idle' });
    } catch (problem) {
      setError((problem as Error).message);
    }
  };

  const useDetected = async () => {
    setAddress('');
    setError(null);
    setCheck({ state: 'idle' });
    await vision.setServerUrl(null);
  };

  const testConnection = async () => {
    if (!vision.serverUrl) return;
    setCheck({ state: 'checking' });
    try {
      // A fresh adapter, so the test really asks the server rather than reusing a cached answer.
      const health = await createHttpAdapter(vision.serverUrl).health();
      const detector = health.detectors.find((item) => item.id === health.default_detector);
      setCheck({
        state: 'ok',
        message: `Connected to ${hostLabel(vision.serverUrl)}. Detector: ${detector?.label ?? health.default_detector}. Analysis format ${health.schema_version}.`,
      });
    } catch (problem) {
      setCheck({ state: 'failed', message: (problem as Error).message });
    }
  };

  const typed = address.trim();
  const unchanged = typed === (vision.custom ? vision.serverUrl : '');

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + space.margin }]}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.header}>
        <AppText variant="heading" accessibilityRole="header" style={styles.grow}>
          Finding holds
        </AppText>
        <Button title="Done" compact onPress={() => router.back()} />
      </View>
      <AppText variant="body" color={colors.text2}>
        Commit sends your wall photo to the vision server on your computer, which outlines the holds and groups them into problems. Start it
        with <AppText variant="body">./demo.sh --lan</AppText> and keep the phone on the same Wi-Fi.
      </AppText>

      <AppText variant="detailMedium" color={colors.text3} accessibilityRole="header">
        Server
      </AppText>
      <AppText variant="action">{vision.serverUrl ? hostLabel(vision.serverUrl) : 'No server set'}</AppText>
      <AppText variant="detail" color={colors.text3}>
        {vision.custom
          ? 'The address you entered.'
          : vision.serverUrl
            ? 'Found from the computer running Expo, on the vision server’s port.'
            : 'Expo did not give a computer address (for example over a tunnel). Enter the address shown by ./demo.sh --lan.'}
      </AppText>
      <Button
        title={check.state === 'checking' ? 'Checking…' : 'Test connection'}
        icon="antenna.radiowaves.left.and.right"
        compact
        busy={check.state === 'checking'}
        disabled={!vision.serverUrl}
        onPress={testConnection}
      />
      {check.state === 'ok' ? <Note>{check.message}</Note> : null}
      {check.state === 'failed' ? (
        <Note>
          {check.message} Check that ./demo.sh --lan is running, the phone is on the same Wi-Fi, and Windows Firewall allows Python on private networks.
        </Note>
      ) : null}

      <Divider />
      <AppText variant="detailMedium" color={colors.text3} accessibilityRole="header">
        Use a different address
      </AppText>
      <TextInput
        value={address}
        onChangeText={(value) => {
          setAddress(value);
          setError(null);
        }}
        placeholder="http://192.168.1.20:8765"
        placeholderTextColor={colors.text3}
        accessibilityLabel="Vision server address"
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        returnKeyType="done"
        onSubmitEditing={saveAddress}
        style={styles.input}
      />
      {error ? (
        <AppText variant="detail" color={colors.text2} accessibilityLiveRegion="polite">
          {error}
        </AppText>
      ) : null}
      <View style={styles.row}>
        <Button title="Save address" compact grow disabled={!typed || unchanged} onPress={saveAddress} />
        {vision.custom && vision.detectedUrl ? <Button title="Use detected" compact grow onPress={useDetected} /> : null}
      </View>

      <Divider />
      <AppText variant="detailMedium" color={colors.text3} accessibilityRole="header">
        Sending photos
      </AppText>
      <AppText variant="body" color={colors.text2}>
        {vision.hasConsent
          ? 'You agreed to send photos to this address. The server processes them in memory and does not save them.'
          : 'Commit asks before it sends the first photo to an address.'}
      </AppText>
      {vision.hasConsent ? <Button title="Ask me again next time" compact onPress={() => vision.forgetConsent()} /> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.paper },
  content: { padding: space.margin, gap: space.gap },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.gap },
  grow: { flex: 1 },
  row: { flexDirection: 'row', gap: space.gap },
  input: {
    ...typeScale.body,
    color: colors.ink,
    minHeight: size.tap,
    paddingHorizontal: space.gap,
    borderRadius: radius.control,
    borderWidth: size.hairline,
    borderColor: colors.line,
    backgroundColor: colors.paper,
  },
});
