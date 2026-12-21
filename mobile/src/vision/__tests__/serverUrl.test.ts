import { defaultServerUrl, hostLabel, normalizeServerUrl } from '../serverUrl';

describe('vision server address', () => {
  it('defaults to the computer running Expo, on the vision port', () => {
    expect(defaultServerUrl('192.168.1.20:8081')).toBe('http://192.168.1.20:8765');
    expect(defaultServerUrl('exp://10.0.0.5:8081/--/')).toBe('http://10.0.0.5:8765');
    expect(defaultServerUrl('my-pc.local:8081', 9000)).toBe('http://my-pc.local:9000');
  });

  it('has no default for tunnels, localhost or a missing host', () => {
    expect(defaultServerUrl('abc-anonymous-8081.exp.direct')).toBeNull();
    expect(defaultServerUrl('localhost:8081')).toBeNull();
    expect(defaultServerUrl(undefined)).toBeNull();
  });

  it('tidies a typed address', () => {
    expect(normalizeServerUrl(' 192.168.1.20:8766/ ')).toBe('http://192.168.1.20:8766');
    expect(normalizeServerUrl('HTTP://192.168.1.20:8765/docs')).toBe('http://192.168.1.20:8765');
    expect(hostLabel('http://192.168.1.20:8765')).toBe('192.168.1.20:8765');
  });

  it('explains why localhost and empty addresses do not work', () => {
    expect(() => normalizeServerUrl('')).toThrow('./demo.sh --lan');
    expect(() => normalizeServerUrl('localhost:8765')).toThrow('the iPhone itself');
  });
});
