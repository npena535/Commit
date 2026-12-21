// The scan in progress: photo, analysis, the problem being checked and its undo history. Temporary
// state, kept apart from saved records (TECH_STACK.md "State"). Saving copies what is needed to SQLite.
import { createContext, type ReactNode, useContext, useReducer } from 'react';

import type { AnalysisDocument } from '@/contract/validate';
import type { PreparedPhoto } from '@/photos/photos';
import type { Box } from '@/wall/geometry';

import { type Draft, type DraftAction, draftReducer, type DraftState, initialDraftState } from './draft';

export interface SessionPhoto extends PreparedPhoto {
  /** The bundled sample wall, not a photo. */
  synthetic: boolean;
}

/** Where the analysis came from. Only "server" is live detection. */
export type AnalysisSource = 'server' | 'sample' | 'manual';

export interface Editing {
  projectId: string;
  snapshotId: string;
}

export interface SessionState {
  photo: SessionPhoto | null;
  /** The framed area sent for analysis; null for the whole photo. */
  region: Box | null;
  analysis: AnalysisDocument | null;
  outlineKey: string | null;
  source: AnalysisSource | null;
  draftState: DraftState | null;
  /** Set when correcting a saved problem rather than creating one. */
  editing: Editing | null;
}

type SessionAction =
  | { type: 'photo'; photo: SessionPhoto | null }
  | { type: 'region'; region: Box | null }
  | { type: 'analysis'; analysis: AnalysisDocument; outlineKey: string | null; source: AnalysisSource }
  | { type: 'start_draft'; draft: Draft; editing?: Editing | null; photo?: SessionPhoto; analysis?: AnalysisDocument; source?: AnalysisSource }
  | { type: 'draft'; action: DraftAction }
  | { type: 'clear' };

const EMPTY: SessionState = { photo: null, region: null, analysis: null, outlineKey: null, source: null, draftState: null, editing: null };

function reducer(state: SessionState, action: SessionAction): SessionState {
  switch (action.type) {
    case 'photo':
      return { ...EMPTY, photo: action.photo };
    case 'region':
      return { ...state, region: action.region };
    case 'analysis':
      return { ...state, analysis: action.analysis, outlineKey: action.outlineKey, source: action.source, draftState: null, editing: null };
    case 'start_draft':
      return {
        ...state,
        photo: action.photo ?? state.photo,
        analysis: action.analysis ?? state.analysis,
        outlineKey: action.analysis ? null : state.outlineKey,
        source: action.analysis ? (action.source ?? 'manual') : state.source,
        draftState: initialDraftState(action.draft),
        editing: action.editing ?? null,
      };
    case 'draft':
      return state.draftState ? { ...state, draftState: draftReducer(state.draftState, action.action) } : state;
    case 'clear':
      return EMPTY;
  }
}

interface SessionContextValue extends SessionState {
  setPhoto(photo: SessionPhoto | null): void;
  setRegion(region: Box | null): void;
  setAnalysis(analysis: AnalysisDocument, outlineKey: string | null, source: AnalysisSource): void;
  /** Begin checking a problem. Pass photo and analysis to start from somewhere other than the current scan. */
  startDraft(draft: Draft, options?: { editing?: Editing | null; photo?: SessionPhoto; analysis?: AnalysisDocument; source?: AnalysisSource }): void;
  dispatchDraft(action: DraftAction): void;
  clear(): void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, EMPTY);
  const value: SessionContextValue = {
    ...state,
    setPhoto: (photo) => dispatch({ type: 'photo', photo }),
    setRegion: (region) => dispatch({ type: 'region', region }),
    setAnalysis: (analysis, outlineKey, source) => dispatch({ type: 'analysis', analysis, outlineKey, source }),
    startDraft: (draft, options = {}) => dispatch({ type: 'start_draft', draft, ...options }),
    dispatchDraft: (action) => dispatch({ type: 'draft', action }),
    clear: () => dispatch({ type: 'clear' }),
  };
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside SessionProvider');
  return value;
}

/** An analysis for marking holds by hand: nothing detected, nothing proposed. */
export function manualAnalysis(photo: { width: number; height: number }, region: Box | null): AnalysisDocument {
  return {
    schema_version: '1.2',
    region,
    image: { width: photo.width, height: photo.height, orientation: 'upright', coordinate_space: 'normalized' },
    model: { id: 'manual', version: '1', kind: 'recorded', inference_performed_locally: false, score_semantics: 'none', license: null, source: null, parameters: {} },
    holds: [],
    problems: [],
    warnings: ['Marked by hand; no detection ran.'],
    timings_ms: {},
  };
}
