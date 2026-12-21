import type { AnalysisDocument, Problem } from '@/contract/validate';

import {
  confirmedFromDraft,
  defaultBoxAt,
  draftFromConfirmed,
  draftFromProblem,
  draftReducer,
  type DraftState,
  initialDraftState,
  makeManualHold,
  nextManualId,
  problemForHold,
  proposals,
  UNDO_LIMIT,
} from '../draft';

const NOW = '2026-12-19T10:00:00.000Z';
const problem = {
  id: 'problem-001',
  display_name: 'Purple · left',
  color_label: 'purple',
  color_rgb: [120, 60, 160],
  hold_ids: ['h1', 'h2', 'h3'],
  ambiguous_hold_ids: [],
  shared_hold_ids: [],
  confidence_grouping: 0.8,
  flags: [],
  needs_start_finish: false,
  bbox: { x: 0, y: 0, width: 0.5, height: 1 },
  position_label: 'left',
} as Problem;

const apply = (state: DraftState, ...actions: Parameters<typeof draftReducer>[1][]) => actions.reduce((current, action) => draftReducer(current, action, NOW), state);

describe('draft', () => {
  it('starts from a proposal, or empty when marking by hand', () => {
    expect(draftFromProblem(problem)).toMatchObject({ sourceProblemId: 'problem-001', name: 'Purple · left', colorLabel: 'purple', holdIds: ['h1', 'h2', 'h3'] });
    expect(draftFromProblem(null)).toMatchObject({ sourceProblemId: null, holdIds: [], name: 'My problem' });
  });

  it('toggles holds and logs each edit', () => {
    const state = apply(initialDraftState(draftFromProblem(problem)), { type: 'toggle', holdId: 'h2' }, { type: 'toggle', holdId: 'h9' });
    expect(state.draft.holdIds).toEqual(['h1', 'h3', 'h9']);
    expect(state.draft.edits).toEqual([
      { op: 'remove_hold', hold_id: 'h2', at: NOW },
      { op: 'add_hold', hold_id: 'h9', at: NOW },
    ]);
  });

  it('removing a hold also clears its start or finish mark', () => {
    const state = apply(initialDraftState(draftFromProblem(problem)), { type: 'endpoint', holdId: 'h1', kind: 'start' }, { type: 'toggle', holdId: 'h1' });
    expect(state.draft.startIds).toEqual([]);
  });

  it('allows split starts, adds an endpoint that was not selected, and keeps start and finish apart', () => {
    let state = apply(
      initialDraftState(draftFromProblem(problem)),
      { type: 'endpoint', holdId: 'h1', kind: 'start' },
      { type: 'endpoint', holdId: 'h2', kind: 'start' },
      { type: 'endpoint', holdId: 'h7', kind: 'finish' },
    );
    expect(state.draft.startIds).toEqual(['h1', 'h2']);
    expect(state.draft.finishIds).toEqual(['h7']);
    expect(state.draft.holdIds).toContain('h7');
    state = apply(state, { type: 'endpoint', holdId: 'h1', kind: 'finish' });
    expect(state.draft.startIds).toEqual(['h2']);
    expect(state.draft.finishIds).toEqual(['h7', 'h1']);
  });

  it('lets a one-hold problem start and finish on the same hold', () => {
    const state = apply(
      initialDraftState(draftFromProblem(null)),
      { type: 'endpoint', holdId: 'h1', kind: 'start' },
      { type: 'endpoint', holdId: 'h1', kind: 'finish' },
    );
    expect(state.draft.startIds).toEqual(['h1']);
    expect(state.draft.finishIds).toEqual(['h1']);
  });

  it('undoes one change at a time, back to the start', () => {
    const start = initialDraftState(draftFromProblem(problem));
    const changed = apply(start, { type: 'toggle', holdId: 'h1' }, { type: 'wall_style', value: 'overhang' });
    const once = draftReducer(changed, { type: 'undo' }, NOW);
    expect(once.draft.wallStyle).toBeNull();
    expect(once.draft.holdIds).toEqual(['h2', 'h3']);
    const twice = draftReducer(once, { type: 'undo' }, NOW);
    expect(twice.draft).toEqual(start.draft);
    expect(draftReducer(twice, { type: 'undo' }, NOW)).toBe(twice);
  });

  it('caps the undo history', () => {
    let state = initialDraftState(draftFromProblem(problem));
    for (let index = 0; index < UNDO_LIMIT + 20; index += 1) state = draftReducer(state, { type: 'toggle', holdId: 'h1' }, NOW);
    expect(state.undo).toHaveLength(UNDO_LIMIT);
  });

  it('adds manual holds with the next free ID, outlined or as a box', () => {
    const box = { x: 0.2, y: 0.3, width: 0.04, height: 0.03 };
    const first = makeManualHold(nextManualId([]), box);
    expect(first).toMatchObject({ id: 'manual-001', bbox: box, polygon: null, source: 'manual', is_volume: false });
    expect(first.center.x).toBeCloseTo(0.22);
    const outlined = makeManualHold('manual-002', box, { bbox: box, polygon: [[0.2, 0.3], [0.24, 0.3], [0.22, 0.33]], color: { label: 'blue', rgb: [0, 0, 255] } });
    expect(outlined.flags).toEqual(['outlined_on_request']);
    expect(nextManualId([first, outlined])).toBe('manual-003');
    const state = apply(initialDraftState(draftFromProblem(null)), { type: 'add_manual', hold: first, outlined: false });
    expect(state.draft.holdIds).toEqual(['manual-001']);
    expect(state.draft.edits[0]).toMatchObject({ op: 'create_hold', hold_id: 'manual-001', outlined: false });
    // Removing a manual hold forgets it entirely.
    expect(apply(state, { type: 'toggle', holdId: 'manual-001' }).draft.manualHolds).toEqual([]);
  });

  it('narrows to the refined holds but keeps start, finish and added holds', () => {
    const manual = makeManualHold('manual-001', { x: 0, y: 0, width: 0.1, height: 0.1 });
    const state = apply(
      initialDraftState({ ...draftFromProblem(problem), needsStartFinish: true }),
      { type: 'add_manual', hold: manual, outlined: false },
      { type: 'endpoint', holdId: 'h1', kind: 'start' },
      { type: 'endpoint', holdId: 'h3', kind: 'finish' },
      { type: 'refined', holdIds: ['h2'] },
    );
    expect(new Set(state.draft.holdIds)).toEqual(new Set(['h2', 'h1', 'h3', 'manual-001']));
    expect(state.draft.refined).toBe(true);
  });

  it('round-trips through the saved form', () => {
    const state = apply(
      initialDraftState(draftFromProblem(problem)),
      { type: 'endpoint', holdId: 'h1', kind: 'start' },
      { type: 'wall_style', value: 'slab' },
      { type: 'top_out', value: true },
    );
    const confirmed = confirmedFromDraft(state.draft);
    expect(confirmed).toEqual({
      source_problem_id: 'problem-001',
      hold_ids: ['h1', 'h2', 'h3'],
      start_hold_ids: ['h1'],
      finish_hold_ids: [],
      manual_holds: [],
      wall_style: 'slab',
      top_out: true,
    });
    expect(state.draft.edits.map((edit) => edit.op)).toEqual(['set_start', 'set_wall_style', 'set_top_out']);
    const reopened = draftFromConfirmed(confirmed, 'Purple · left', 'purple', state.draft.edits);
    expect(reopened).toMatchObject({ holdIds: ['h1', 'h2', 'h3'], startIds: ['h1'], wallStyle: 'slab', topOut: true, refined: true });
    // Problems saved before top-outs existed open as an ordinary finish.
    const { top_out: _unused, ...older } = confirmed;
    expect(draftFromConfirmed(older, 'Old', null, []).topOut).toBe(false);
  });

  it('toggling top-out twice is undoable and a repeat is ignored', () => {
    const on = apply(initialDraftState(draftFromProblem(problem)), { type: 'top_out', value: true });
    expect(apply(on, { type: 'top_out', value: true })).toBe(on);
    expect(apply(on, { type: 'undo' }).draft.topOut).toBe(false);
  });

  it('sizes a tapped hold like the median detected hold', () => {
    const analysis = {
      image: { width: 1000, height: 1000 },
      holds: [0.02, 0.04, 0.06].map((size, index) => ({ id: `h${index}`, is_volume: false, bbox: { x: 0, y: 0, width: size, height: size } })),
    } as unknown as AnalysisDocument;
    expect(defaultBoxAt({ x: 0.5, y: 0.5 }, analysis)).toEqual({ x: 0.48, y: 0.48, width: 0.04, height: 0.04 });
    // Near an edge it stays on the photo.
    expect(defaultBoxAt({ x: 0.99, y: 0 }, analysis)).toEqual({ x: 0.96, y: 0, width: 0.04, height: 0.04 });
  });

  it('offers proposals with two or more climbing holds and finds the problem for a tapped hold', () => {
    const analysis = {
      holds: [
        { id: 'h1', is_volume: false },
        { id: 'h2', is_volume: false },
        { id: 'h3', is_volume: false },
        { id: 'v1', is_volume: true },
      ],
      problems: [
        { ...problem, id: 'big', hold_ids: ['h1', 'h2', 'h3', 'v1'] },
        { ...problem, id: 'lonely', hold_ids: ['h3', 'v1'] },
      ],
    } as unknown as AnalysisDocument;
    expect(proposals(analysis).map((item) => item.id)).toEqual(['big']);
    expect(problemForHold(analysis, 'h3')?.id).toBe('big');
    expect(problemForHold(analysis, 'nope')).toBeNull();
  });
});
