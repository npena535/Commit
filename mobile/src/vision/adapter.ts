// Replaceable analysis adapter (TECH_STACK.md "Detecting routes" step 4). Screens only see this
// interface, so the HTTP server can later be swapped for an on-device model without touching them.
import type { AnalysisDocument } from '@/contract/validate';
import type { OutlinedHold } from '@/session/draft';
import type { Box, Point } from '@/wall/geometry';

export interface PhotoForAnalysis {
  /** Local file URI of the upright JPEG. */
  uri: string;
  name: string;
  width: number;
  height: number;
}

export interface AnalyseOptions {
  /** Only this part of the photo is analysed. Null for the whole photo. */
  region: Box | null;
  signal?: AbortSignal;
}

export interface AnalysisResult {
  analysis: AnalysisDocument;
  /** Server-side handle for outlining missed holds on this photo; null when not available. */
  outlineKey: string | null;
}

export interface AnalysisAdapter {
  kind: 'http' | 'sample';
  /** True when analysis sends the photo somewhere, so the app must ask first. */
  sendsPhoto: boolean;
  /** Where the photo goes, for the consent prompt and errors, e.g. "your computer at 192.168.1.20". */
  destination: string;
  analyse(photo: PhotoForAnalysis, options: AnalyseOptions): Promise<AnalysisResult>;
  /** Outline a missed hold from a tap or a dragged box. Rejects with status 422 when nothing is there. */
  outline?(outlineKey: string, prompt: { point?: Point; box?: Box }): Promise<OutlinedHold>;
  /** Narrow a proposal to the holds between confirmed start and finish holds. */
  refine?(analysis: AnalysisDocument, problemId: string, startIds: string[], finishIds: string[]): Promise<{ hold_ids: string[] }>;
}

export type AnalysisErrorKind = 'unreachable' | 'timeout' | 'cancelled' | 'rejected' | 'server' | 'invalid';

export class AnalysisError extends Error {
  constructor(
    readonly kind: AnalysisErrorKind,
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'AnalysisError';
  }
}
