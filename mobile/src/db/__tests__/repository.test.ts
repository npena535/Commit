/**
 * @jest-environment node
 */
// The app's real migrations and SQL, run on Node's built-in SQLite.
import { readFileSync } from 'fs';
import { join } from 'path';

import type { AnalysisDocument } from '@/contract/validate';
import type { Confirmed } from '@/session/draft';
import { openTestDb } from '@/test-utils/nodeSqlite';

import { MIGRATIONS } from '../migrations';
import {
  addAttempt,
  addNote,
  answerCue,
  deleteBeta,
  getBeta,
  openCue,
  recordCue,
  saveBeta,
  createProject,
  deleteNote,
  deleteProject,
  getProject,
  getSetting,
  listProjects,
  migrate,
  saveVersion,
  setSetting,
  updateProject,
} from '../repository';

const analysis = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', '..', 'contracts/examples/synthetic-wall.analysis.json'), 'utf8')) as AnalysisDocument;

const confirmed: Confirmed = {
  source_problem_id: 'problem-002',
  hold_ids: ['hold-004', 'hold-007', 'manual-001'],
  start_hold_ids: ['hold-007'],
  finish_hold_ids: ['hold-004'],
  manual_holds: [
    { id: 'manual-001', bbox: { x: 0.4, y: 0.1, width: 0.03, height: 0.02 }, center: { x: 0.415, y: 0.11 }, area: 0.0006, is_volume: false, source: 'manual', polygon: null },
  ],
  wall_style: 'overhang',
};

async function setup() {
  const db = openTestDb();
  await migrate(db);
  await createProject(db, {
    ids: { project: 'p1', snapshot: 's1', version: 'v1' },
    name: 'Purple · left',
    colorLabel: 'purple',
    photo: { path: 'projects/p1/photo.jpg', name: 'wall.jpg', width: 1200, height: 1500, synthetic: true },
    thumbnailPath: 'projects/p1/thumb-1.jpg',
    analysis,
    confirmed,
    edits: [{ op: 'remove_hold', hold_id: 'hold-011', at: '2026-12-19T10:00:00.000Z' }],
    now: '2026-12-19T10:00:00.000Z',
  });
  return db;
}

describe('repository', () => {
  it('migrates once and records the schema version', async () => {
    const db = openTestDb();
    await migrate(db);
    await migrate(db);
    expect(await db.getFirstAsync('PRAGMA user_version', [])).toEqual({ user_version: MIGRATIONS.length });
  });

  it('upgrades a database from the first release without losing problems', async () => {
    const db = openTestDb();
    await db.execAsync('PRAGMA foreign_keys = ON;');
    await db.execAsync(MIGRATIONS[0]);
    await db.execAsync('PRAGMA user_version = 1');
    await db.runAsync(
      `INSERT INTO projects (id, name, status, photo_path, photo_name, photo_width, photo_height, created_at, updated_at, current_version_id)
       VALUES ('old', 'Old one', 'trying', 'projects/old/photo.jpg', 'wall.jpg', 1200, 1500, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z', 'ov')`,
      [],
    );
    await db.runAsync("INSERT INTO analysis_snapshots VALUES ('os', 'old', '1.2', 'classical', ?, '2026-12-01T00:00:00Z')", [JSON.stringify(analysis)]);
    await db.runAsync(
      `INSERT INTO problem_versions (id, project_id, snapshot_id, number, hold_ids, start_hold_ids, finish_hold_ids, manual_holds, edits, created_at)
       VALUES ('ov', 'old', 'os', 1, '["hold-004"]', '[]', '[]', '[]', '[]', '2026-12-01T00:00:00Z')`,
      [],
    );
    await migrate(db);
    const detail = await getProject(db, 'old');
    expect(detail?.version).toMatchObject({ hold_ids: ['hold-004'], top_out: false });
    expect(detail?.cues).toEqual([]);
    expect(detail?.myBeta).toBeNull();
  });

  it('saves a problem with its analysis snapshot, confirmed holds and edits, and reads it back', async () => {
    const db = await setup();
    const detail = await getProject(db, 'p1');
    expect(detail?.project).toMatchObject({ name: 'Purple · left', status: 'trying', synthetic: true, photo_width: 1200, current_version_id: 'v1' });
    expect(detail?.analysis).toEqual(analysis);
    expect(detail?.version).toMatchObject({ number: 1, snapshot_id: 's1', ...confirmed });
    expect(detail?.version.edits).toEqual([{ op: 'remove_hold', hold_id: 'hold-011', at: '2026-12-19T10:00:00.000Z' }]);
    expect(await getProject(db, 'missing')).toBeNull();
  });

  it('lists problems newest first with hold and attempt counts', async () => {
    const db = await setup();
    await createProject(db, {
      ids: { project: 'p2', snapshot: 's2', version: 'v2' },
      name: 'Red · right',
      colorLabel: 'red',
      photo: { path: 'projects/p2/photo.jpg', name: 'wall.jpg', width: 1200, height: 1500, synthetic: false },
      thumbnailPath: null,
      analysis,
      confirmed: { ...confirmed, hold_ids: ['hold-001'], wall_style: null },
      edits: [],
      now: '2026-12-19T11:00:00.000Z',
    });
    await addNote(db, { id: 'n1', projectId: 'p2', body: 'Lower left foot', now: '2026-12-19T11:30:00.000Z' });
    await addNote(db, { id: 'n2', projectId: 'p2', body: 'Higher right foot stopped the swing', now: '2026-12-19T11:45:00.000Z' });
    await addAttempt(db, { id: 'a1', projectId: 'p1', versionId: 'v1', outcome: 'fell', difficulty: 'Feet cut', lastHoldId: 'hold-007', note: null, now: '2026-12-19T12:00:00.000Z' });
    const list = await listProjects(db);
    expect(list.map((item) => item.id)).toEqual(['p1', 'p2']);
    expect(list[0]).toMatchObject({ hold_count: 3, attempt_count: 1, last_attempt_at: '2026-12-19T12:00:00.000Z', wall_style: 'overhang', latest_note: null });
    expect(list[1]).toMatchObject({ hold_count: 1, attempt_count: 0, last_attempt_at: null, synthetic: false, latest_note: 'Higher right foot stopped the swing' });
  });

  it('logs attempts against the version climbed; a send marks the problem Sent', async () => {
    const db = await setup();
    await addAttempt(db, { id: 'a1', projectId: 'p1', versionId: 'v1', outcome: 'fell', difficulty: 'Swung off', lastHoldId: 'hold-004', note: '  Higher right foot  ', now: '2026-12-19T12:00:00.000Z' });
    await addAttempt(db, { id: 'a2', projectId: 'p1', versionId: 'v1', outcome: 'sent', difficulty: 'Feet cut', lastHoldId: 'hold-004', note: '', now: '2026-12-19T12:30:00.000Z' });
    const detail = await getProject(db, 'p1');
    expect(detail?.project.status).toBe('sent');
    expect(detail?.attempts).toEqual([
      { id: 'a2', version_id: 'v1', outcome: 'sent', difficulty: null, last_hold_id: null, note: null, created_at: '2026-12-19T12:30:00.000Z' },
      { id: 'a1', version_id: 'v1', outcome: 'fell', difficulty: 'Swung off', last_hold_id: 'hold-004', note: 'Higher right foot', created_at: '2026-12-19T12:00:00.000Z' },
    ]);
  });

  it('saves corrected holds as a new version and keeps earlier attempts linked to the old one', async () => {
    const db = await setup();
    await addAttempt(db, { id: 'a1', projectId: 'p1', versionId: 'v1', outcome: 'fell', difficulty: 'Other', lastHoldId: null, note: null, now: '2026-12-19T12:00:00.000Z' });
    const number = await saveVersion(db, {
      id: 'v2',
      projectId: 'p1',
      snapshotId: 's1',
      confirmed: { ...confirmed, hold_ids: ['hold-004', 'hold-007'] },
      edits: [],
      thumbnailPath: null,
      now: '2026-12-19T13:00:00.000Z',
    });
    expect(number).toBe(2);
    const detail = await getProject(db, 'p1');
    expect(detail?.version).toMatchObject({ id: 'v2', number: 2, hold_ids: ['hold-004', 'hold-007'] });
    expect(detail?.project.thumbnail_path).toBe('projects/p1/thumb-1.jpg');
    expect(detail?.attempts[0].version_id).toBe('v1');
    expect(await db.getAllAsync('SELECT id FROM problem_versions ORDER BY number', [])).toEqual([{ id: 'v1' }, { id: 'v2' }]);
  });

  it('keeps a top-out finish with the version', async () => {
    const db = await setup();
    await saveVersion(db, { id: 'v2', projectId: 'p1', snapshotId: 's1', confirmed: { ...confirmed, top_out: true }, edits: [], thumbnailPath: null, now: '2026-12-19T13:00:00.000Z' });
    expect((await getProject(db, 'p1'))?.version.top_out).toBe(true);
    expect((await listProjects(db))[0].top_out).toBe(true);
  });

  it('records cues and asks about only the latest one', async () => {
    const db = await setup();
    await addAttempt(db, { id: 'a1', projectId: 'p1', versionId: 'v1', outcome: 'fell', difficulty: 'Swung off', lastHoldId: 'hold-007', note: null, now: '2026-12-19T12:00:00.000Z' });
    await recordCue(db, { id: 'c1', projectId: 'p1', versionId: 'v1', attemptId: 'a1', cueId: 'flag-left', holdId: 'hold-007', difficulty: 'Swung off', now: '2026-12-19T12:00:01.000Z' });
    let detail = await getProject(db, 'p1');
    expect(openCue(detail!.cues)).toMatchObject({ id: 'c1', cue_id: 'flag-left', attempt_id: 'a1', feedback: null });
    await answerCue(db, 'c1', 'helped', '2026-12-19T12:10:00.000Z');
    detail = await getProject(db, 'p1');
    expect(detail?.cues[0].feedback).toBe('helped');
    expect(openCue(detail!.cues)).toBeNull();
    await recordCue(db, { id: 'c2', projectId: 'p1', versionId: 'v1', attemptId: null, cueId: 'toe-hook', holdId: null, difficulty: null, now: '2026-12-19T12:20:00.000Z' });
    detail = await getProject(db, 'p1');
    expect(detail?.cues.map((cue) => cue.id)).toEqual(['c2', 'c1']);
    expect(openCue(detail!.cues)?.id).toBe('c2');
  });

  it('keeps one beta per problem', async () => {
    const db = await setup();
    const states = [{ LH: 'hold-007', RH: 'hold-007', LF: null, RF: null }];
    await saveBeta(db, { id: 'b1', projectId: 'p1', versionId: 'v1', source: 'suggested', states, reach: 'average', now: '2026-12-19T12:00:00.000Z' });
    await saveBeta(db, { id: 'b2', projectId: 'p1', versionId: 'v1', source: 'climber', states: [...states, { ...states[0], RH: 'hold-004' }], reach: null, now: '2026-12-19T12:05:00.000Z' });
    const beta = await getBeta(db, 'p1');
    expect(beta).toMatchObject({ id: 'b2', source: 'climber', reach: null });
    expect(beta?.states).toHaveLength(2);
    expect(await db.getFirstAsync('SELECT COUNT(*) AS n FROM betas', [])).toEqual({ n: 1 });
    await deleteBeta(db, 'p1');
    expect(await getBeta(db, 'p1')).toBeNull();
  });

  it('renames, changes status and keeps notes', async () => {
    const db = await setup();
    await updateProject(db, 'p1', { name: '  The purple roof  ', status: 'sent' }, '2026-12-19T14:00:00.000Z');
    await expect(updateProject(db, 'p1', { name: '   ' }, '2026-12-19T14:00:00.000Z')).rejects.toThrow('needs a name');
    await addNote(db, { id: 'n1', projectId: 'p1', body: 'Higher right foot stopped the swing', now: '2026-12-19T14:00:00.000Z' });
    await addNote(db, { id: 'n2', projectId: 'p1', body: '   ', now: '2026-12-19T14:01:00.000Z' });
    let detail = await getProject(db, 'p1');
    expect(detail?.project).toMatchObject({ name: 'The purple roof', status: 'sent' });
    expect(detail?.notes.map((note) => note.body)).toEqual(['Higher right foot stopped the swing']);
    await deleteNote(db, 'n1');
    detail = await getProject(db, 'p1');
    expect(detail?.notes).toEqual([]);
  });

  it('deletes a problem with everything recorded about it', async () => {
    const db = await setup();
    await addAttempt(db, { id: 'a1', projectId: 'p1', versionId: 'v1', outcome: 'sent', difficulty: null, lastHoldId: null, note: null, now: '2026-12-19T12:00:00.000Z' });
    await addNote(db, { id: 'n1', projectId: 'p1', body: 'note', now: '2026-12-19T12:00:00.000Z' });
    await recordCue(db, { id: 'c1', projectId: 'p1', versionId: 'v1', attemptId: null, cueId: 'rehearse-move', holdId: null, difficulty: null, now: '2026-12-19T12:00:00.000Z' });
    await saveBeta(db, { id: 'b1', projectId: 'p1', versionId: 'v1', source: 'suggested', states: [], reach: null, now: '2026-12-19T12:00:00.000Z' });
    await deleteProject(db, 'p1');
    for (const table of ['projects', 'analysis_snapshots', 'problem_versions', 'attempts', 'notes', 'cues', 'betas']) {
      expect(await db.getFirstAsync(`SELECT COUNT(*) AS n FROM ${table}`, [])).toEqual({ n: 0 });
    }
  });

  it('rejects an attempt that points at no saved version', async () => {
    const db = await setup();
    await expect(
      addAttempt(db, { id: 'a1', projectId: 'p1', versionId: 'nope', outcome: 'fell', difficulty: null, lastHoldId: null, note: null, now: '2026-12-19T12:00:00.000Z' }),
    ).rejects.toThrow(/FOREIGN KEY/);
  });

  it('stores settings', async () => {
    const db = await setup();
    expect(await getSetting(db, 'server_url')).toBeNull();
    await setSetting(db, 'server_url', 'http://192.168.1.20:8765');
    await setSetting(db, 'server_url', 'http://192.168.1.21:8765');
    expect(await getSetting(db, 'server_url')).toBe('http://192.168.1.21:8765');
    await setSetting(db, 'server_url', null);
    expect(await getSetting(db, 'server_url')).toBeNull();
  });
});
