/**
 * @jest-environment node
 */
import { readFileSync } from 'fs';
import { join } from 'path';

import type { AnalysisDocument } from '@/contract/validate';
import { addAttempt, addNote, createProject, getProject, migrate, recordCue, saveBeta } from '@/db/repository';
import { openTestDb } from '@/test-utils/nodeSqlite';

import { buildProblemExport, exportPhotoName } from '../problemExport';

jest.mock('expo-file-system', () => ({ File: class {}, Directory: class {}, Paths: {} }));
jest.mock('expo-sharing', () => ({}));

const analysis = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', '..', 'contracts/examples/synthetic-wall.analysis.json'), 'utf8')) as AnalysisDocument;

async function saved() {
  const db = openTestDb();
  await migrate(db);
  const holdIds = analysis.problems[0].hold_ids.slice(0, 3);
  await createProject(db, {
    ids: { project: 'p1', snapshot: 's1', version: 'v1' },
    name: 'Purple · left',
    colorLabel: 'purple',
    photo: { path: 'projects/p1/photo.jpg', name: 'wall.jpg', width: analysis.image.width, height: analysis.image.height, synthetic: true },
    thumbnailPath: null,
    analysis,
    confirmed: {
      source_problem_id: analysis.problems[0].id,
      hold_ids: [...holdIds, 'manual-001'],
      start_hold_ids: [holdIds[0]],
      finish_hold_ids: [holdIds[2]],
      manual_holds: [{ id: 'manual-001', bbox: { x: 0.4, y: 0.1, width: 0.03, height: 0.02 }, center: { x: 0.415, y: 0.11 }, area: 0.0006, is_volume: false, source: 'manual', polygon: null }],
      wall_style: 'overhang',
      top_out: true,
    },
    edits: [{ op: 'create_hold', hold_id: 'manual-001', bbox: { x: 0.4, y: 0.1, width: 0.03, height: 0.02 }, outlined: false, at: '2026-12-19T10:00:00.000Z' }],
    now: '2026-12-19T10:00:00.000Z',
  });
  await addAttempt(db, { id: 'a1', projectId: 'p1', versionId: 'v1', outcome: 'fell', difficulty: 'Swung off', lastHoldId: holdIds[1], note: null, now: '2026-12-19T11:00:00.000Z' });
  await recordCue(db, { id: 'c1', projectId: 'p1', versionId: 'v1', attemptId: 'a1', cueId: 'flag-left', holdId: holdIds[1], difficulty: 'Swung off', now: '2026-12-19T11:00:01.000Z' });
  await addNote(db, { id: 'n1', projectId: 'p1', body: 'Higher right foot', now: '2026-12-19T11:05:00.000Z' });
  await saveBeta(db, { id: 'b1', projectId: 'p1', versionId: 'v1', source: 'climber', states: [{ LH: holdIds[0], RH: holdIds[0], LF: null, RF: null }], reach: null, now: '2026-12-19T11:06:00.000Z' });
  return { detail: (await getProject(db, 'p1'))!, holdIds };
}

describe('problem export', () => {
  it('writes the saved-problem format with history and an evaluate.py reference', async () => {
    const { detail, holdIds } = await saved();
    const data = buildProblemExport(detail);
    expect(data).toMatchObject({
      format: 'commit.saved-problem',
      format_version: 1,
      name: 'Purple · left',
      photo: { name: 'wall.jpg', synthetic: true },
      confirmed: { start_hold_ids: [holdIds[0]], finish_hold_ids: [holdIds[2]], wall_style: 'overhang', top_out: true },
      my_beta: { source: 'climber' },
    });
    expect(data.attempts).toHaveLength(1);
    expect(data.cues[0]).toMatchObject({ cue_id: 'flag-left', attempt_id: 'a1' });
    expect(data.notes[0].body).toBe('Higher right foot');

    const { reference } = data;
    // Named like the file Share photo writes, not the camera's "wall.jpg", so photos pair up in a folder.
    expect(reference.photo).toBe('Purple-left.jpg');
    expect(reference.photo).toBe(exportPhotoName('Purple · left'));
    expect(reference.image_size).toEqual({ width: analysis.image.width, height: analysis.image.height });
    expect(reference.coordinate_space).toBe('normalized');
    expect(reference.holds.map((hold) => hold.id)).toEqual([...holdIds, 'manual-001']);
    for (const hold of reference.holds) {
      const [x1, y1, x2, y2] = hold.bbox;
      expect(x2).toBeGreaterThan(x1);
      expect(y2).toBeGreaterThan(y1);
      for (const value of hold.bbox) {
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(1);
      }
    }
    expect(reference.problems).toEqual([{ id: 'purple-left', hold_ids: [...holdIds, 'manual-001'] }]);
    // Round-trips as JSON.
    expect(JSON.parse(JSON.stringify(data)).reference).toEqual(reference);
  });
});
