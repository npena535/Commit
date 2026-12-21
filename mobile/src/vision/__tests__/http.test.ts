import { readFileSync } from 'fs';
import { join } from 'path';

import { AnalysisError } from '../adapter';
import { createHttpAdapter } from '../http';

jest.mock('expo-file-system', () => ({ File: class {} }));

const example = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', '..', 'contracts/examples/synthetic-wall.analysis.json'), 'utf8'));
const health = { status: 'ok', server: 'commit-vision', version: '0.9', schema_version: '1.2', default_detector: 'sam', detectors: [] };
const photo = { uri: 'file:///cache/wall.jpg', name: 'wall.jpg', width: 1200, height: 1500 };
const BASE = 'http://192.168.1.20:8765';

function respond(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => headers[name] ?? null },
    json: async () => body,
  } as unknown as Response;
}

/** A fake fetch that answers health and then whatever the test gives for the other paths. */
function fakeFetch(routes: Record<string, () => Response | Promise<Response>>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = jest.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const path = url.slice(BASE.length);
    const route = routes[path] ?? (path === '/api/health' ? () => respond(health) : null);
    if (!route) throw new TypeError('Network request failed');
    return route();
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls };
}

// On the phone this is an expo-file-system File; in Jest, Node's FormData wants a real Blob.
const filePart = () => new Blob(['jpeg bytes'], { type: 'image/jpeg' });

describe('HTTP analysis adapter', () => {
  it('checks the server, then posts the photo, the server default detector and the framed region', async () => {
    const { fetchImpl, calls } = fakeFetch({ '/analyse': () => respond(example, 200, { 'X-Outline-Key': 'abc123def456' }) });
    const adapter = createHttpAdapter(BASE, { fetch: fetchImpl, filePart });
    const region = { x: 0.1, y: 0.2, width: 0.5, height: 0.6 };
    const result = await adapter.analyse(photo, { region });

    expect(calls.map((call) => call.url)).toEqual([`${BASE}/api/health`, `${BASE}/analyse`]);
    const form = calls[1].init.body as FormData;
    expect(form.get('detector')).toBe('sam');
    expect(form.get('sensitivity')).toBe('medium');
    expect(form.get('region')).toBe(JSON.stringify(region));
    expect((form.get('image') as File).name).toBe('wall.jpg');
    expect(result.outlineKey).toBe('abc123def456');
    expect(result.analysis.holds).toHaveLength(example.holds.length);

    // Health is asked once per adapter.
    await adapter.analyse(photo, { region: null });
    expect(calls.filter((call) => call.url.endsWith('/api/health'))).toHaveLength(1);
  });

  it('explains an unreachable server in terms the climber can act on', async () => {
    const adapter = createHttpAdapter(BASE, { fetch: (async () => Promise.reject(new TypeError('Network request failed'))) as unknown as typeof fetch, filePart });
    await expect(adapter.analyse(photo, { region: null })).rejects.toMatchObject({ kind: 'unreachable', message: expect.stringContaining('./demo.sh --lan') });
  });

  it('passes on the server message for a rejected photo', async () => {
    const { fetchImpl } = fakeFetch({ '/analyse': () => respond({ detail: 'Photo is larger than 30 MB.' }, 413) });
    const adapter = createHttpAdapter(BASE, { fetch: fetchImpl, filePart });
    await expect(adapter.analyse(photo, { region: null })).rejects.toMatchObject({ kind: 'rejected', status: 413, message: 'Photo is larger than 30 MB.' });
  });

  it('refuses an answer that breaks the contract', async () => {
    const broken = { ...example, holds: [{ ...example.holds[0], bbox: { x: 2, y: 0, width: 0.1, height: 0.1 } }], problems: [] };
    const { fetchImpl } = fakeFetch({ '/analyse': () => respond(broken) });
    const adapter = createHttpAdapter(BASE, { fetch: fetchImpl, filePart });
    await expect(adapter.analyse(photo, { region: null })).rejects.toMatchObject({ kind: 'invalid' });
  });

  it('refuses a server that is not the Commit vision server or speaks another major format', async () => {
    const other = fakeFetch({ '/api/health': () => respond({ ...health, server: 'something-else' }) });
    await expect(createHttpAdapter(BASE, { fetch: other.fetchImpl, filePart }).health()).rejects.toMatchObject({ kind: 'invalid' });
    const future = fakeFetch({ '/api/health': () => respond({ ...health, schema_version: '2.0' }) });
    await expect(createHttpAdapter(BASE, { fetch: future.fetchImpl, filePart }).health()).rejects.toThrow('format 2.0');
  });

  it('times out, and tells a cancel apart from a timeout', async () => {
    const hang = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))))) as unknown as typeof fetch;
    const slow = createHttpAdapter(BASE, { fetch: hang, filePart, healthTimeoutMs: 20 });
    await expect(slow.health()).rejects.toMatchObject({ kind: 'timeout' });

    const controller = new AbortController();
    const pending = createHttpAdapter(BASE, { fetch: hang, filePart }).health(controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ kind: 'cancelled' });
  });

  it('outlines a missed hold and reports "nothing there" as a 422', async () => {
    const outlined = { bbox: { x: 0.1, y: 0.1, width: 0.02, height: 0.02 }, polygon: [[0.1, 0.1], [0.12, 0.1], [0.11, 0.12]] };
    const ok = fakeFetch({ '/api/outline': () => respond(outlined) });
    const adapter = createHttpAdapter(BASE, { fetch: ok.fetchImpl, filePart });
    await expect(adapter.outline!('key12345', { point: { x: 0.11, y: 0.11 } })).resolves.toEqual(outlined);
    expect(JSON.parse(ok.calls[0].init.body as string)).toEqual({ key: 'key12345', point: { x: 0.11, y: 0.11 }, box: null });

    const none = fakeFetch({ '/api/outline': () => respond({ detail: 'No hold found there.' }, 422) });
    const error = await createHttpAdapter(BASE, { fetch: none.fetchImpl, filePart }).outline!('key12345', { point: { x: 0.5, y: 0.5 } }).catch((caught) => caught);
    expect(error).toBeInstanceOf(AnalysisError);
    expect(error).toMatchObject({ status: 422, message: 'No hold found there.' });
  });
});
