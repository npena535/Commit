// SQLite schema, one migration per entry. Never edit a shipped migration: append a new one.
// PRAGMA user_version records how many have run.

export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE projects (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'trying' CHECK (status IN ('trying', 'sent')),
    color_label TEXT,
    photo_path TEXT NOT NULL,              -- relative to the app's documents directory
    photo_name TEXT NOT NULL,
    photo_width INTEGER NOT NULL CHECK (photo_width > 0),
    photo_height INTEGER NOT NULL CHECK (photo_height > 0),
    synthetic INTEGER NOT NULL DEFAULT 0,  -- 1 for the bundled sample wall
    thumbnail_path TEXT,
    current_version_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  -- The analysis exactly as received. Corrections refer to it and never overwrite it.
  CREATE TABLE analysis_snapshots (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    schema_version TEXT NOT NULL,
    model_id TEXT NOT NULL,
    document TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  -- The climber's confirmed problem. Each save is a new version; attempts point at the version they were on.
  CREATE TABLE problem_versions (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    snapshot_id TEXT NOT NULL REFERENCES analysis_snapshots (id) ON DELETE CASCADE,
    number INTEGER NOT NULL,
    source_problem_id TEXT,
    hold_ids TEXT NOT NULL,                -- JSON arrays
    start_hold_ids TEXT NOT NULL,
    finish_hold_ids TEXT NOT NULL,
    manual_holds TEXT NOT NULL,
    wall_style TEXT,
    edits TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (project_id, number)
  );

  CREATE TABLE attempts (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    version_id TEXT NOT NULL REFERENCES problem_versions (id) ON DELETE CASCADE,
    outcome TEXT NOT NULL CHECK (outcome IN ('sent', 'fell')),
    difficulty TEXT,
    last_hold_id TEXT,
    note TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE notes (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE settings (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
  );

  CREATE INDEX attempts_by_project ON attempts (project_id, created_at);
  CREATE INDEX notes_by_project ON notes (project_id, created_at);
  CREATE INDEX versions_by_project ON problem_versions (project_id, number);
  `,
  `
  -- A finish that tops out over the wall instead of matching a hold (PRD step 4).
  ALTER TABLE problem_versions ADD COLUMN top_out INTEGER NOT NULL DEFAULT 0;

  -- Cues shown after an attempt or on request, and whether they helped. PRD validation: track
  -- whether hints helped, alongside sends.
  CREATE TABLE cues (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    version_id TEXT NOT NULL REFERENCES problem_versions (id) ON DELETE CASCADE,
    attempt_id TEXT REFERENCES attempts (id) ON DELETE SET NULL,
    cue_id TEXT NOT NULL,
    hold_id TEXT,
    difficulty TEXT,
    feedback TEXT CHECK (feedback IN ('helped', 'no', 'skipped')),
    created_at TEXT NOT NULL,
    answered_at TEXT
  );

  -- The climber's own beta: a suggested option they kept, or a sequence they recorded. One per problem.
  CREATE TABLE betas (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    version_id TEXT NOT NULL REFERENCES problem_versions (id) ON DELETE CASCADE,
    source TEXT NOT NULL CHECK (source IN ('suggested', 'climber')),
    states TEXT NOT NULL,                  -- JSON array of {LH, RH, LF, RF}
    reach TEXT,
    created_at TEXT NOT NULL
  );

  CREATE INDEX cues_by_project ON cues (project_id, created_at);
  CREATE INDEX betas_by_project ON betas (project_id, created_at);
  `,
];
