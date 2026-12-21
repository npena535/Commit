// The problem being checked: which holds belong, start and finish, holds the climber added, wall
// style and every edit. Pure, so undo and the edit log are easy to test. Mirrors the PC prototype
// (vision/web/app.js) and the saved-problem format in contracts/README.md.
import type { AnalysisDocument, Problem } from '@/contract/validate';
import type { Box, OutlineHold, Point } from '@/wall/geometry';

export const WALL_STYLES = ['slab', 'vertical', 'overhang', 'roof', 'mixed', 'unsure'] as const;
export type WallStyle = (typeof WALL_STYLES)[number];

/** A hold the climber added. Outlined by the server when it could, otherwise a plain box. */
export interface ManualHold extends OutlineHold {
  source: 'manual';
  color?: { label: string; rgb: number[] } | null;
  flags?: string[];
}

export type Edit =
  | { op: 'add_hold' | 'remove_hold' | 'set_start' | 'unset_start' | 'set_finish' | 'unset_finish'; hold_id: string; at: string }
  | { op: 'create_hold'; hold_id: string; bbox: Box; outlined: boolean; at: string }
  | { op: 'set_wall_style'; value: WallStyle; at: string }
  | { op: 'set_top_out'; value: boolean; at: string }
  | { op: 'refine_by_start_finish'; hold_ids: string[]; at: string };

export interface Draft {
  sourceProblemId: string | null;
  name: string;
  colorLabel: string | null;
  holdIds: string[];
  startIds: string[];
  finishIds: string[];
  manualHolds: ManualHold[];
  wallStyle: WallStyle | null;
  /** The finish is topping out over the wall rather than matching a hold. */
  topOut: boolean;
  edits: Edit[];
  /** The proposal was narrowed to the holds between the confirmed start and finish. */
  refined: boolean;
  /** Another line of the same colour may share these holds: ask for start and finish first. */
  needsStartFinish: boolean;
}

export interface DraftState {
  draft: Draft;
  /** Earlier drafts, most recent last. */
  undo: Draft[];
}

export type DraftAction =
  | { type: 'toggle'; holdId: string }
  | { type: 'endpoint'; holdId: string; kind: 'start' | 'finish' }
  | { type: 'add_manual'; hold: ManualHold; outlined: boolean }
  | { type: 'wall_style'; value: WallStyle }
  | { type: 'top_out'; value: boolean }
  | { type: 'refined'; holdIds: string[] }
  | { type: 'undo' };

export const UNDO_LIMIT = 100;

const without = (list: string[], id: string) => list.filter((item) => item !== id);

export function draftFromProblem(problem: Problem | null): Draft {
  return {
    sourceProblemId: problem?.id ?? null,
    name: problem?.display_name ?? 'My problem',
    colorLabel: problem?.color_label ?? null,
    holdIds: problem ? [...problem.hold_ids] : [],
    startIds: [],
    finishIds: [],
    manualHolds: [],
    wallStyle: null,
    topOut: false,
    edits: [],
    refined: false,
    needsStartFinish: problem?.needs_start_finish ?? false,
  };
}

export function initialDraftState(draft: Draft): DraftState {
  return { draft, undo: [] };
}

function change(state: DraftState, next: Draft): DraftState {
  return { draft: next, undo: [...state.undo, state.draft].slice(-UNDO_LIMIT) };
}

/** Apply one action. `now` is injectable so tests are deterministic. */
export function draftReducer(state: DraftState, action: DraftAction, now: string = new Date().toISOString()): DraftState {
  const draft = state.draft;
  switch (action.type) {
    case 'undo': {
      if (!state.undo.length) return state;
      return { draft: state.undo[state.undo.length - 1], undo: state.undo.slice(0, -1) };
    }
    case 'toggle': {
      const { holdId } = action;
      const member = draft.holdIds.includes(holdId);
      if (member) {
        return change(state, {
          ...draft,
          holdIds: without(draft.holdIds, holdId),
          startIds: without(draft.startIds, holdId),
          finishIds: without(draft.finishIds, holdId),
          manualHolds: draft.manualHolds.filter((hold) => hold.id !== holdId),
          edits: [...draft.edits, { op: 'remove_hold', hold_id: holdId, at: now }],
        });
      }
      return change(state, {
        ...draft,
        holdIds: [...draft.holdIds, holdId],
        edits: [...draft.edits, { op: 'add_hold', hold_id: holdId, at: now }],
      });
    }
    case 'endpoint': {
      const { holdId, kind } = action;
      const key = kind === 'start' ? 'startIds' : 'finishIds';
      const other = kind === 'start' ? 'finishIds' : 'startIds';
      const on = draft[key].includes(holdId);
      if (on) {
        return change(state, {
          ...draft,
          [key]: without(draft[key], holdId),
          edits: [...draft.edits, { op: `unset_${kind}`, hold_id: holdId, at: now }],
        });
      }
      // A one-hold problem may start and finish on the same hold; otherwise a hold is one or the other.
      const keepOther = draft.holdIds.length <= 1;
      return change(state, {
        ...draft,
        [key]: [...draft[key], holdId],
        [other]: keepOther ? draft[other] : without(draft[other], holdId),
        holdIds: draft.holdIds.includes(holdId) ? draft.holdIds : [...draft.holdIds, holdId],
        edits: [...draft.edits, { op: `set_${kind}`, hold_id: holdId, at: now }],
      });
    }
    case 'add_manual': {
      const { hold, outlined } = action;
      return change(state, {
        ...draft,
        manualHolds: [...draft.manualHolds, hold],
        holdIds: [...draft.holdIds, hold.id],
        edits: [...draft.edits, { op: 'create_hold', hold_id: hold.id, bbox: hold.bbox, outlined, at: now }],
      });
    }
    case 'wall_style': {
      if (draft.wallStyle === action.value) return state;
      return change(state, {
        ...draft,
        wallStyle: action.value,
        edits: [...draft.edits, { op: 'set_wall_style', value: action.value, at: now }],
      });
    }
    case 'top_out': {
      if (draft.topOut === action.value) return state;
      return change(state, {
        ...draft,
        topOut: action.value,
        edits: [...draft.edits, { op: 'set_top_out', value: action.value, at: now }],
      });
    }
    case 'refined': {
      const kept = new Set([...action.holdIds, ...draft.startIds, ...draft.finishIds, ...draft.manualHolds.map((hold) => hold.id)]);
      return change(state, {
        ...draft,
        holdIds: [...kept],
        refined: true,
        edits: [...draft.edits, { op: 'refine_by_start_finish', hold_ids: action.holdIds, at: now }],
      });
    }
  }
}

/** Next free ID for a hold the climber adds: manual-001, manual-002, ... */
export function nextManualId(manualHolds: readonly ManualHold[]): string {
  const used = manualHolds.map((hold) => Number(hold.id.slice('manual-'.length))).filter(Number.isFinite);
  return `manual-${String((used.length ? Math.max(...used) : 0) + 1).padStart(3, '0')}`;
}

export interface OutlinedHold {
  bbox: Box;
  polygon?: [number, number][] | null;
  center?: Point;
  area?: number;
  is_volume?: boolean;
  color?: { label: string; rgb: number[] } | null;
  flags?: string[];
}

export function makeManualHold(id: string, box: Box, outlined: OutlinedHold | null = null): ManualHold {
  return {
    id,
    bbox: outlined?.bbox ?? box,
    polygon: outlined?.polygon ?? null,
    center: outlined?.center ?? { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    area: outlined?.area ?? box.width * box.height,
    is_volume: outlined?.is_volume ?? false,
    source: 'manual',
    ...(outlined?.color ? { color: outlined.color } : {}),
    ...(outlined ? { flags: outlined.flags ?? ['outlined_on_request'] } : {}),
  };
}

/** A box the size of a typical hold in this photo, centred on a tap. */
export function defaultBoxAt(point: Point, analysis: Pick<AnalysisDocument, 'holds' | 'image'>): Box {
  const boxes = analysis.holds.filter((hold) => !hold.is_volume).map((hold) => hold.bbox);
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const aspect = analysis.image.width / analysis.image.height;
  const width = boxes.length ? median(boxes.map((box) => box.width)) : 0.05;
  const height = boxes.length ? median(boxes.map((box) => box.height)) : 0.05 * aspect;
  return {
    x: Math.min(Math.max(0, point.x - width / 2), 1 - width),
    y: Math.min(Math.max(0, point.y - height / 2), 1 - height),
    width,
    height,
  };
}

/** What gets saved: the climber's choices, kept separate from the analysis they refer to. */
export interface Confirmed {
  source_problem_id: string | null;
  hold_ids: string[];
  start_hold_ids: string[];
  finish_hold_ids: string[];
  manual_holds: ManualHold[];
  wall_style: WallStyle | null;
  /** Absent in problems saved before top-outs existed: treat as false. */
  top_out?: boolean;
}

export function confirmedFromDraft(draft: Draft): Confirmed {
  return {
    source_problem_id: draft.sourceProblemId,
    hold_ids: [...draft.holdIds],
    start_hold_ids: [...draft.startIds],
    finish_hold_ids: [...draft.finishIds],
    manual_holds: draft.manualHolds,
    wall_style: draft.wallStyle,
    top_out: draft.topOut,
  };
}

export function draftFromConfirmed(confirmed: Confirmed, name: string, colorLabel: string | null, edits: Edit[]): Draft {
  return {
    sourceProblemId: confirmed.source_problem_id,
    name,
    colorLabel,
    holdIds: [...confirmed.hold_ids],
    startIds: [...confirmed.start_hold_ids],
    finishIds: [...confirmed.finish_hold_ids],
    manualHolds: [...confirmed.manual_holds],
    wallStyle: confirmed.wall_style,
    topOut: Boolean(confirmed.top_out),
    edits: [...edits],
    refined: true,
    needsStartFinish: false,
  };
}

/** Proposals worth offering: at least two climbing holds (volumes don't count). */
export function climbingHoldIds(problem: Problem, analysis: Pick<AnalysisDocument, 'holds'>): string[] {
  const volumes = new Set(analysis.holds.filter((hold) => hold.is_volume).map((hold) => hold.id));
  return problem.hold_ids.filter((id) => !volumes.has(id));
}

export function proposals(analysis: AnalysisDocument): Problem[] {
  return analysis.problems.filter((problem) => climbingHoldIds(problem, analysis).length >= 2);
}

/** The largest proposal containing a hold, so tapping a hold picks its problem. */
export function problemForHold(analysis: AnalysisDocument, holdId: string): Problem | null {
  const containing = analysis.problems.filter((problem) => problem.hold_ids.includes(holdId));
  containing.sort((a, b) => climbingHoldIds(b, analysis).length - climbingHoldIds(a, analysis).length);
  return containing[0] ?? null;
}

/** Holds shown dashed: uncertain detections and volumes, plus the proposal's ambiguous ones. */
export function uncertainHoldIds(analysis: AnalysisDocument, problem?: Problem | null): Set<string> {
  return new Set([
    ...(problem?.ambiguous_hold_ids ?? []),
    ...analysis.holds.filter((hold) => hold.is_volume || (hold.detection_score ?? 1) < 0.45).map((hold) => hold.id),
  ]);
}
