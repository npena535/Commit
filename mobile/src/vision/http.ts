// The local vision server (vision/server.py) over HTTP. Development only: plain HTTP on a trusted
// Wi-Fi network, to the computer running `./demo.sh --lan`. The server processes photos in memory.
import { File } from 'expo-file-system';

import { parseAnalysis, SUPPORTED_SCHEMA_MAJOR } from '@/contract/validate';
import type { OutlinedHold } from '@/session/draft';

import { type AnalysisAdapter, AnalysisError, type AnalyseOptions, type PhotoForAnalysis } from './adapter';
import { hostLabel } from './serverUrl';

export interface ServerHealth {
  version: string;
  schema_version: string;
  default_detector: string;
  detectors: { id: string; label: string; available: boolean }[];
}

export interface HttpDeps {
  fetch?: typeof fetch;
  /** The image part for the upload. expo/fetch sends an expo-file-system File as the file's bytes. */
  filePart?: (photo: PhotoForAnalysis) => Blob;
  healthTimeoutMs?: number;
  analyseTimeoutMs?: number;
}

/** Segment Anything on a laptop CPU takes about 5–25 s; leave room for a cold start and a big photo. */
export const ANALYSE_TIMEOUT_MS = 180_000;
export const HEALTH_TIMEOUT_MS = 5_000;

function defaultFilePart(photo: PhotoForAnalysis): Blob {
  return new File(photo.uri) as unknown as Blob;
}

/** An AbortSignal that fires on the caller's signal or after `ms`, whichever comes first. */
function withTimeout(ms: number, outer?: AbortSignal): { signal: AbortSignal; timedOut: () => boolean; done: () => void } {
  const controller = new AbortController();
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    controller.abort();
  }, ms);
  const forward = () => controller.abort();
  if (outer?.aborted) controller.abort();
  outer?.addEventListener('abort', forward);
  return {
    signal: controller.signal,
    timedOut: () => expired,
    done: () => {
      clearTimeout(timer);
      outer?.removeEventListener('abort', forward);
    },
  };
}

function detailFrom(body: unknown, status: number): string {
  const detail = (body as { detail?: unknown } | null)?.detail;
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail) && detail.length) {
    return detail.map((item) => (item as { msg?: string })?.msg ?? String(item)).join('; ');
  }
  return `The vision server answered ${status}.`;
}

export function createHttpAdapter(baseUrl: string, deps: HttpDeps = {}): AnalysisAdapter & { health(signal?: AbortSignal): Promise<ServerHealth> } {
  const doFetch = deps.fetch ?? fetch;
  const filePart = deps.filePart ?? defaultFilePart;
  const where = `your computer at ${hostLabel(baseUrl)}`;
  let cachedHealth: ServerHealth | null = null;

  async function request(path: string, init: RequestInit, timeoutMs: number, outer?: AbortSignal): Promise<Response> {
    const timeout = withTimeout(timeoutMs, outer);
    try {
      return await doFetch(`${baseUrl}${path}`, { ...init, signal: timeout.signal });
    } catch {
      if (outer?.aborted) throw new AnalysisError('cancelled', 'Analysis cancelled. Your photo is still here.');
      if (timeout.timedOut()) {
        throw new AnalysisError('timeout', `${where} took too long to answer. Try framing a smaller area, or mark the holds yourself.`);
      }
      throw new AnalysisError(
        'unreachable',
        `Can't reach ${where}. Check that ./demo.sh --lan is running and that the iPhone is on the same Wi-Fi.`,
      );
    } finally {
      timeout.done();
    }
  }

  async function readJson<T>(response: Response): Promise<T> {
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const kind = response.status >= 500 ? 'server' : 'rejected';
      throw new AnalysisError(kind, detailFrom(body, response.status), response.status);
    }
    if (body === null) throw new AnalysisError('invalid', `${where} sent an empty or unreadable answer.`);
    return body as T;
  }

  async function health(signal?: AbortSignal): Promise<ServerHealth> {
    const response = await request('/api/health', { method: 'GET' }, deps.healthTimeoutMs ?? HEALTH_TIMEOUT_MS, signal);
    const body = await readJson<ServerHealth>(response);
    if ((body as { server?: string }).server !== 'commit-vision') {
      throw new AnalysisError('invalid', `${hostLabel(baseUrl)} answered, but it is not the Commit vision server.`);
    }
    if (Number.parseInt(body.schema_version, 10) !== SUPPORTED_SCHEMA_MAJOR) {
      throw new AnalysisError('invalid', `The vision server speaks analysis format ${body.schema_version}; this app reads ${SUPPORTED_SCHEMA_MAJOR}.x.`);
    }
    cachedHealth = body;
    return body;
  }

  return {
    kind: 'http',
    sendsPhoto: true,
    destination: where,
    health,

    async analyse(photo: PhotoForAnalysis, { region, signal }: AnalyseOptions) {
      const server = cachedHealth ?? (await health(signal));
      const form = new FormData();
      form.append('image', filePart(photo), photo.name);
      form.append('detector', server.default_detector);
      form.append('sensitivity', 'medium');
      if (region) form.append('region', JSON.stringify(region));
      const response = await request('/analyse', { method: 'POST', body: form }, deps.analyseTimeoutMs ?? ANALYSE_TIMEOUT_MS, signal);
      const body = await readJson<unknown>(response);
      try {
        return { analysis: parseAnalysis(body), outlineKey: response.headers.get('X-Outline-Key') };
      } catch (error) {
        throw new AnalysisError('invalid', (error as Error).message);
      }
    },

    async outline(outlineKey, { point, box }) {
      const response = await request(
        '/api/outline',
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: outlineKey, point: point ?? null, box: box ?? null }) },
        15_000,
      );
      return readJson<OutlinedHold>(response);
    },

    async refine(analysis, problemId, startIds, finishIds) {
      const response = await request(
        '/api/refine',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ analysis, problem_id: problemId, start_ids: startIds, finish_ids: finishIds }),
        },
        15_000,
      );
      return readJson<{ hold_ids: string[] }>(response);
    },
  };
}
