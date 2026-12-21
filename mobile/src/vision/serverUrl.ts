// Where the vision server is. During development the phone already reaches the computer running
// Expo (Metro), and `./demo.sh --lan` runs the vision server on that same computer, so the default
// is that computer's address on the vision server's port.

export const DEFAULT_VISION_PORT = 8765;

/** "192.168.1.20:8081" (Expo's hostUri) -> "http://192.168.1.20:8765". Null if there is no usable host. */
export function defaultServerUrl(hostUri: string | null | undefined, port = DEFAULT_VISION_PORT): string | null {
  if (!hostUri) return null;
  const host = hostUri.replace(/^[a-z]+:\/\//i, '').split('/')[0];
  const bracketed = host.match(/^\[([^\]]+)\]/);
  const name = bracketed ? `[${bracketed[1]}]` : host.split(':')[0];
  if (!name || name.endsWith('.exp.direct') || name === 'localhost' || name === '127.0.0.1') {
    // Tunnel addresses reach Metro only; localhost on the phone is the phone itself.
    return null;
  }
  return `http://${name}:${port}`;
}

/** Tidy a typed address: add http://, drop a trailing slash and any path. Throws if it is not a URL. */
export function normalizeServerUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) throw new Error('Enter the address shown by ./demo.sh --lan, such as http://192.168.1.20:8765');
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  const match = withScheme.match(/^(https?):\/\/([^/\s?#]+)/i);
  if (!match) throw new Error(`"${input}" is not an address`);
  const [, scheme, authority] = match;
  if (/^(localhost|127\.0\.0\.1)(:|$)/i.test(authority)) {
    throw new Error("localhost on the iPhone is the iPhone itself. Use your computer's address from ./demo.sh --lan.");
  }
  return `${scheme.toLowerCase()}://${authority}`;
}

/** Host part for messages: "http://192.168.1.20:8765" -> "192.168.1.20:8765". */
export function hostLabel(url: string): string {
  return url.replace(/^https?:\/\//i, '');
}
