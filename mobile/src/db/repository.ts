// Saved problems, attempts and notes. Every function takes the database, so the same SQL runs on the
// phone (expo-sqlite) and in tests (Node's built-in SQLite, see src/db/testing.ts).
import type { BodyState, Reach } from '@/beta/planner';
import type { AnalysisDocument } from '@/contract/validate';
import type { Confirmed, Edit, ManualHold, WallStyle } from '@/session/draft';

import { MIGRATIONS } from './migrations';

type BindValue = string | number | null;

/** The part of expo-sqlite's SQLiteDatabase this app uses. */
export interface Db {
  execAsync(source: string): Promise<void>;
  runAsync(source: string, params: BindValue[]): Promise<unknown>;
  getAllAsync<T>(source: string, params: BindValue[]): Promise<T[]>;
  getFirstAsync<T>(source: string, params: BindValue[]): Promise<T | null>;
  withTransactionAsync(task: () => Promise<void>): Promise<void>;
}

export type Status = 'trying' | 'sent';
export type Outcome = 'sent' | 'fell';

/** What happened on an attempt that didn't send (PRD "The first session", step 7). */
export const DIFFICULTIES = ['Feet cut', 'Swung off', "Couldn't reach", 'Slipped', 'Pumped', 'Other'] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

export interface ProjectRow {
  id: string;
  name: string;
  status: Status;
  color_label: string | null;
  photo_path: string;
  photo_name: string;
  photo_width: number;
  photo_height: number;
  synthetic: boolean;
  thumbnail_path: string | null;
  current_version_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProjectSummary extends ProjectRow {
  wall_style: WallStyle | null;
  top_out: boolean;
  hold_count: number;
  attempt_count: number;
  last_attempt_at: string | null;
  /** The most recent note, so "Higher right foot stopped the swing" is there on the next visit. */
  latest_note: string | null;
}

export interface Version extends Confirmed {
  top_out: boolean;
  id: string;
  number: number;
  snapshot_id: string;
  edits: Edit[];
  created_at: string;
}

export interface Attempt {
  id: string;
  version_id: string;
  outcome: Outcome;
  difficulty: string | null;
  last_hold_id: string | null;
  note: string | null;
  created_at: string;
}

export interface Note {
  id: string;
  body: string;
  created_at: string;
}

/** What the climber said about a cue on their next go. */
export type CueFeedback = 'helped' | 'no' | 'skipped';

export interface CueRecord {
  id: string;
  version_id: string;
  attempt_id: string | null;
  cue_id: string;
  hold_id: string | null;
  difficulty: string | null;
  feedback: CueFeedback | null;
  created_at: string;
}

export interface SavedBeta {
  id: string;
  version_id: string;
  source: 'suggested' | 'climber';
  states: BodyState[];
  reach: Reach | null;
  created_at: string;
}

export interface ProjectDetail {
  project: ProjectRow;
  analysis: AnalysisDocument;
  version: Version;
  attempts: Attempt[];
  notes: Note[];
  /** Newest first. */
  cues: CueRecord[];
  myBeta: SavedBeta | null;
}

export async function migrate(db: Db): Promise<void> {
  await db.execAsync('PRAGMA journal_mode = WAL;');
  await db.execAsync('PRAGMA foreign_keys = ON;');
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version', []);
  const current = row?.user_version ?? 0;
  for (let index = current; index < MIGRATIONS.length; index += 1) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(MIGRATIONS[index]);
      await db.execAsync(`PRAGMA user_version = ${index + 1}`);
    });
  }
}

type RawProject = Omit<ProjectRow, 'synthetic'> & { synthetic: number };

const toProject = (row: RawProject): ProjectRow => ({ ...row, synthetic: row.synthetic === 1 });

interface RawVersion {
  id: string;
  number: number;
  snapshot_id: string;
  source_problem_id: string | null;
  hold_ids: string;
  start_hold_ids: string;
  finish_hold_ids: string;
  manual_holds: string;
  wall_style: WallStyle | null;
  top_out: number;
  edits: string;
  created_at: string;
}

function toVersion(row: RawVersion): Version {
  return {
    id: row.id,
    number: row.number,
    snapshot_id: row.snapshot_id,
    source_problem_id: row.source_problem_id,
    hold_ids: JSON.parse(row.hold_ids) as string[],
    start_hold_ids: JSON.parse(row.start_hold_ids) as string[],
    finish_hold_ids: JSON.parse(row.finish_hold_ids) as string[],
    manual_holds: JSON.parse(row.manual_holds) as ManualHold[],
    wall_style: row.wall_style,
    top_out: row.top_out === 1,
    edits: JSON.parse(row.edits) as Edit[],
    created_at: row.created_at,
  };
}

async function insertVersion(
  db: Db,
  input: { id: string; projectId: string; snapshotId: string; confirmed: Confirmed; edits: Edit[]; now: string },
): Promise<number> {
  const next = await db.getFirstAsync<{ number: number }>(
    'SELECT COALESCE(MAX(number), 0) + 1 AS number FROM problem_versions WHERE project_id = ?',
    [input.projectId],
  );
  const number = next?.number ?? 1;
  const { confirmed } = input;
  await db.runAsync(
    `INSERT INTO problem_versions (id, project_id, snapshot_id, number, source_problem_id, hold_ids, start_hold_ids,
       finish_hold_ids, manual_holds, wall_style, top_out, edits, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.id,
      input.projectId,
      input.snapshotId,
      number,
      confirmed.source_problem_id,
      JSON.stringify(confirmed.hold_ids),
      JSON.stringify(confirmed.start_hold_ids),
      JSON.stringify(confirmed.finish_hold_ids),
      JSON.stringify(confirmed.manual_holds),
      confirmed.wall_style,
      confirmed.top_out ? 1 : 0,
      JSON.stringify(input.edits),
      input.now,
    ],
  );
  return number;
}

export interface NewProject {
  ids: { project: string; snapshot: string; version: string };
  name: string;
  colorLabel: string | null;
  photo: { path: string; name: string; width: number; height: number; synthetic: boolean };
  thumbnailPath: string | null;
  analysis: AnalysisDocument;
  confirmed: Confirmed;
  edits: Edit[];
  now: string;
}

/** Save a new problem: the photo record, the analysis snapshot and version 1 of the confirmed holds. */
export async function createProject(db: Db, input: NewProject): Promise<void> {
  const { ids, photo, now } = input;
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `INSERT INTO projects (id, name, status, color_label, photo_path, photo_name, photo_width, photo_height, synthetic,
         thumbnail_path, current_version_id, created_at, updated_at)
       VALUES (?, ?, 'trying', ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      [ids.project, input.name, input.colorLabel, photo.path, photo.name, photo.width, photo.height, photo.synthetic ? 1 : 0, input.thumbnailPath, now, now],
    );
    await db.runAsync(
      'INSERT INTO analysis_snapshots (id, project_id, schema_version, model_id, document, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [ids.snapshot, ids.project, input.analysis.schema_version ?? '1.2', input.analysis.model.id, JSON.stringify(input.analysis), now],
    );
    await insertVersion(db, { id: ids.version, projectId: ids.project, snapshotId: ids.snapshot, confirmed: input.confirmed, edits: input.edits, now });
    await db.runAsync('UPDATE projects SET current_version_id = ? WHERE id = ?', [ids.version, ids.project]);
  });
}

/** Save corrected holds as a new version on the same analysis snapshot. Earlier versions and their attempts stay. */
export async function saveVersion(
  db: Db,
  input: { id: string; projectId: string; snapshotId: string; confirmed: Confirmed; edits: Edit[]; thumbnailPath: string | null; now: string },
): Promise<number> {
  let number = 0;
  await db.withTransactionAsync(async () => {
    number = await insertVersion(db, input);
    await db.runAsync('UPDATE projects SET current_version_id = ?, thumbnail_path = COALESCE(?, thumbnail_path), updated_at = ? WHERE id = ?', [
      input.id,
      input.thumbnailPath,
      input.now,
      input.projectId,
    ]);
  });
  return number;
}

export async function getProject(db: Db, id: string): Promise<ProjectDetail | null> {
  const raw = await db.getFirstAsync<RawProject>('SELECT * FROM projects WHERE id = ?', [id]);
  if (!raw?.current_version_id) return null;
  const version = await db.getFirstAsync<RawVersion>('SELECT * FROM problem_versions WHERE id = ?', [raw.current_version_id]);
  if (!version) return null;
  const snapshot = await db.getFirstAsync<{ document: string }>('SELECT document FROM analysis_snapshots WHERE id = ?', [version.snapshot_id]);
  if (!snapshot) return null;
  const attempts = await db.getAllAsync<Attempt>(
    'SELECT id, version_id, outcome, difficulty, last_hold_id, note, created_at FROM attempts WHERE project_id = ? ORDER BY created_at DESC, rowid DESC',
    [id],
  );
  const notes = await db.getAllAsync<Note>('SELECT id, body, created_at FROM notes WHERE project_id = ? ORDER BY created_at DESC, rowid DESC', [id]);
  return {
    project: toProject(raw),
    analysis: JSON.parse(snapshot.document) as AnalysisDocument,
    version: toVersion(version),
    attempts,
    notes,
    cues: await listCues(db, id),
    myBeta: await getBeta(db, id),
  };
}

export async function listProjects(db: Db): Promise<ProjectSummary[]> {
  type Raw = RawProject & {
    wall_style: WallStyle | null;
    top_out: number | null;
    hold_count: number | null;
    attempt_count: number;
    last_attempt_at: string | null;
    latest_note: string | null;
  };
  const rows = await db.getAllAsync<Raw>(
    `SELECT p.*,
            v.wall_style AS wall_style,
            v.top_out AS top_out,
            json_array_length(v.hold_ids) AS hold_count,
            (SELECT COUNT(*) FROM attempts a WHERE a.project_id = p.id) AS attempt_count,
            (SELECT MAX(a.created_at) FROM attempts a WHERE a.project_id = p.id) AS last_attempt_at,
            (SELECT n.body FROM notes n WHERE n.project_id = p.id ORDER BY n.created_at DESC, n.rowid DESC LIMIT 1) AS latest_note
       FROM projects p
       LEFT JOIN problem_versions v ON v.id = p.current_version_id
      ORDER BY p.updated_at DESC`,
    [],
  );
  return rows.map((row) => ({
    ...toProject(row),
    wall_style: row.wall_style,
    top_out: row.top_out === 1,
    hold_count: row.hold_count ?? 0,
    attempt_count: row.attempt_count,
    last_attempt_at: row.last_attempt_at,
    latest_note: row.latest_note,
  }));
}

export async function updateProject(db: Db, id: string, changes: { name?: string; status?: Status }, now: string): Promise<void> {
  if (changes.name !== undefined) {
    const name = changes.name.trim();
    if (!name) throw new Error('A problem needs a name.');
    await db.runAsync('UPDATE projects SET name = ?, updated_at = ? WHERE id = ?', [name, now, id]);
  }
  if (changes.status !== undefined) {
    await db.runAsync('UPDATE projects SET status = ?, updated_at = ? WHERE id = ?', [changes.status, now, id]);
  }
}

export interface NewAttempt {
  id: string;
  projectId: string;
  versionId: string;
  outcome: Outcome;
  difficulty: string | null;
  lastHoldId: string | null;
  note: string | null;
  now: string;
}

/** Log an attempt against the version climbed. A send also marks the problem Sent. */
export async function addAttempt(db: Db, input: NewAttempt): Promise<void> {
  const note = input.note?.trim() || null;
  const sent = input.outcome === 'sent';
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      'INSERT INTO attempts (id, project_id, version_id, outcome, difficulty, last_hold_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [input.id, input.projectId, input.versionId, input.outcome, sent ? null : input.difficulty, sent ? null : input.lastHoldId, note, input.now],
    );
    await db.runAsync(`UPDATE projects SET updated_at = ?${sent ? ", status = 'sent'" : ''} WHERE id = ?`, [input.now, input.projectId]);
  });
}

export async function deleteAttempt(db: Db, id: string): Promise<void> {
  await db.runAsync('DELETE FROM attempts WHERE id = ?', [id]);
}

export async function addNote(db: Db, input: { id: string; projectId: string; body: string; now: string }): Promise<void> {
  const body = input.body.trim();
  if (!body) return;
  await db.withTransactionAsync(async () => {
    await db.runAsync('INSERT INTO notes (id, project_id, body, created_at) VALUES (?, ?, ?, ?)', [input.id, input.projectId, body, input.now]);
    await db.runAsync('UPDATE projects SET updated_at = ? WHERE id = ?', [input.now, input.projectId]);
  });
}

export async function deleteNote(db: Db, id: string): Promise<void> {
  await db.runAsync('DELETE FROM notes WHERE id = ?', [id]);
}

/** Delete a problem and everything recorded about it. The caller deletes its photo files. */
export async function deleteProject(db: Db, id: string): Promise<void> {
  await db.runAsync('DELETE FROM projects WHERE id = ?', [id]);
}

/** Record a cue the climber was shown, after an attempt or on request. */
export async function recordCue(
  db: Db,
  input: { id: string; projectId: string; versionId: string; attemptId: string | null; cueId: string; holdId: string | null; difficulty: string | null; now: string },
): Promise<void> {
  await db.runAsync(
    'INSERT INTO cues (id, project_id, version_id, attempt_id, cue_id, hold_id, difficulty, feedback, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)',
    [input.id, input.projectId, input.versionId, input.attemptId, input.cueId, input.holdId, input.difficulty, input.now],
  );
}

/** Whether a cue helped, asked on the next attempt. */
export async function answerCue(db: Db, id: string, feedback: CueFeedback, now: string): Promise<void> {
  await db.runAsync('UPDATE cues SET feedback = ?, answered_at = ? WHERE id = ?', [feedback, now, id]);
}

export async function listCues(db: Db, projectId: string): Promise<CueRecord[]> {
  return db.getAllAsync<CueRecord>(
    'SELECT id, version_id, attempt_id, cue_id, hold_id, difficulty, feedback, created_at FROM cues WHERE project_id = ? ORDER BY created_at DESC, rowid DESC',
    [projectId],
  );
}

/** The latest cue, if the climber hasn't said yet whether it helped. Older unanswered cues are left alone. */
export function openCue(cues: readonly CueRecord[]): CueRecord | null {
  const latest = cues[0];
  return latest && latest.feedback === null ? latest : null;
}

/** Keep one beta per problem: saving replaces the previous one. */
export async function saveBeta(
  db: Db,
  input: { id: string; projectId: string; versionId: string; source: SavedBeta['source']; states: BodyState[]; reach: Reach | null; now: string },
): Promise<void> {
  await db.withTransactionAsync(async () => {
    await db.runAsync('DELETE FROM betas WHERE project_id = ?', [input.projectId]);
    await db.runAsync('INSERT INTO betas (id, project_id, version_id, source, states, reach, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
      input.id,
      input.projectId,
      input.versionId,
      input.source,
      JSON.stringify(input.states),
      input.reach,
      input.now,
    ]);
    await db.runAsync('UPDATE projects SET updated_at = ? WHERE id = ?', [input.now, input.projectId]);
  });
}

export async function getBeta(db: Db, projectId: string): Promise<SavedBeta | null> {
  const row = await db.getFirstAsync<Omit<SavedBeta, 'states'> & { states: string }>(
    'SELECT id, version_id, source, states, reach, created_at FROM betas WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
    [projectId],
  );
  return row ? { ...row, states: JSON.parse(row.states) as BodyState[] } : null;
}

export async function deleteBeta(db: Db, projectId: string): Promise<void> {
  await db.runAsync('DELETE FROM betas WHERE project_id = ?', [projectId]);
}

export async function getSetting(db: Db, key: string): Promise<string | null> {
  const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM settings WHERE key = ?', [key]);
  return row?.value ?? null;
}

export async function setSetting(db: Db, key: string, value: string | null): Promise<void> {
  if (value === null) await db.runAsync('DELETE FROM settings WHERE key = ?', [key]);
  else await db.runAsync('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [key, value]);
}
