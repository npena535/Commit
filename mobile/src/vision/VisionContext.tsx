// Which vision server to use, and whether the climber agreed to send photos to it. Stored in SQLite.
import Constants from 'expo-constants';
import { useSQLiteContext } from 'expo-sqlite';
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react';
import { Alert } from 'react-native';

import { getSetting, setSetting } from '@/db/repository';

import type { AnalysisAdapter } from './adapter';
import { createHttpAdapter, type ServerHealth } from './http';
import { defaultServerUrl, hostLabel } from './serverUrl';

type HttpAdapter = AnalysisAdapter & { health(signal?: AbortSignal): Promise<ServerHealth> };

interface VisionContextValue {
  /** The address in use: the climber's choice, or the computer running Expo. */
  serverUrl: string | null;
  /** Detected from Expo's dev server; null outside development or over a tunnel. */
  detectedUrl: string | null;
  /** True when the climber typed an address rather than using the detected one. */
  custom: boolean;
  adapter: HttpAdapter | null;
  setServerUrl(url: string | null): Promise<void>;
  /** Ask before the first photo goes to this server. Resolves true to send. */
  confirmUpload(adapter: AnalysisAdapter): Promise<boolean>;
  forgetConsent(): Promise<void>;
  hasConsent: boolean;
}

const VisionContext = createContext<VisionContextValue | null>(null);

const SERVER_KEY = 'vision.server_url';
const consentKey = (url: string) => `vision.upload_consent.${url}`;

function detectHost(): string | null {
  const fromConfig = Constants.expoConfig?.hostUri;
  const fromGo = (Constants.expoGoConfig as { debuggerHost?: string } | null)?.debuggerHost;
  return defaultServerUrl(fromConfig ?? fromGo ?? null);
}

export function VisionProvider({ children }: { children: ReactNode }) {
  const db = useSQLiteContext();
  const detectedUrl = detectHost();
  const [chosen, setChosen] = useState<string | null>(null);
  /** Consent as stored for one address; a different address has none until it is loaded or given. */
  const [consent, setConsent] = useState<{ url: string; granted: boolean } | null>(null);
  const serverUrl = chosen ?? detectedUrl;
  const hasConsent = Boolean(serverUrl && consent?.url === serverUrl && consent.granted);

  useEffect(() => {
    let active = true;
    getSetting(db, SERVER_KEY).then((value) => {
      if (active) setChosen(value);
    });
    return () => {
      active = false;
    };
  }, [db]);

  useEffect(() => {
    if (!serverUrl) return;
    let active = true;
    getSetting(db, consentKey(serverUrl)).then((value) => {
      if (active) setConsent({ url: serverUrl, granted: value !== null });
    });
    return () => {
      active = false;
    };
  }, [db, serverUrl]);

  // One adapter per address, so its cached server check is reused.
  const adapter = useMemo<HttpAdapter | null>(() => (serverUrl ? createHttpAdapter(serverUrl) : null), [serverUrl]);

  const value: VisionContextValue = {
    serverUrl,
    detectedUrl,
    custom: chosen !== null,
    adapter,
    hasConsent,
    async setServerUrl(url) {
      await setSetting(db, SERVER_KEY, url);
      setChosen(url);
    },
    confirmUpload(target) {
      if (!target.sendsPhoto || hasConsent) return Promise.resolve(true);
      return new Promise((resolve) => {
        Alert.alert(
          'Send this photo to your computer?',
          `Commit will send it over your Wi-Fi to ${target.destination} to find the holds. The local server processes it in memory and does not save it. Use this only on a network you trust.`,
          [
            { text: 'Not now', style: 'cancel', onPress: () => resolve(false) },
            {
              text: 'Send',
              onPress: () => {
                if (serverUrl) {
                  setSetting(db, consentKey(serverUrl), new Date().toISOString()).catch(() => undefined);
                  setConsent({ url: serverUrl, granted: true });
                }
                resolve(true);
              },
            },
          ],
          { cancelable: true, onDismiss: () => resolve(false) },
        );
      });
    },
    async forgetConsent() {
      if (!serverUrl) return;
      await setSetting(db, consentKey(serverUrl), null);
      setConsent({ url: serverUrl, granted: false });
    },
  };

  return <VisionContext.Provider value={value}>{children}</VisionContext.Provider>;
}

export function useVision(): VisionContextValue {
  const value = useContext(VisionContext);
  if (!value) throw new Error('useVision must be used inside VisionProvider');
  return value;
}

export { hostLabel };
