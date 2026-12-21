# Contracts

Versioned data shared by `vision/` (Python) and the `mobile/` app (TypeScript).

| File | What it is |
| --- | --- |
| `analysis.schema.json` | JSON Schema (draft 2020-12) for the `POST /analyse` response, schema version `1.2` (1.2 added `region`, the framed area that was analysed). Generated from the Pydantic models in `vision/contract.py`; a test fails if they drift. |
| `examples/synthetic-wall.analysis.json` | Output of the built-in colour detector on the synthetic wall (`vision/fixtures/make_sample.py`). Timings removed. **Synthetic, not a photo.** |
| `examples/synthetic-wall.truth.json` | Ground truth for that synthetic wall, in the reference format `python -m vision.evaluate` reads. |

Regenerate the schema after changing `vision/contract.py`:

```bash
vision/.venv/Scripts/python.exe -m vision.contract --write
```

For TypeScript types later, generate from the schema (for example with `json-schema-to-typescript`) rather than writing them by hand.

## Rules the app must keep

- Every point, box and outline is a fraction of the **upright** (EXIF-corrected) original image. Apply aspect-fit, zoom and pan in the viewer only.
- `detection_score` (detector) and `confidence_grouping` (grouping heuristic) are separate and must not be combined into one "accuracy" number. `model.score_semantics` says whether a score is a probability or a heuristic.
- Problems are **proposals**. Store the climber's confirmed membership, start and finish holds, wall style and edits separately, next to the analysis snapshot they refer to. Reanalysis creates a new snapshot and never silently replaces confirmed choices.
- `needs_start_finish: true` means ask for the start and finish before trusting membership. `POST /api/refine` narrows the proposal once they are known.
- Hold IDs are stable for the same photo, detector, settings and frame only. Saved corrections refer to the snapshot they were made on.
- `region` is where the climber framed the problem. Holds outside it were not looked for. Open the photo zoomed to it.
- Suggested beta is not part of the analysis contract. It is computed on the device from the confirmed holds: by `vision/web/js/beta.js` in the PC prototype, and by its TypeScript port `mobile/src/beta/planner.ts` in the app. The app saves only the beta the climber keeps or records (see below).

## Saved problem (prototype format)

The PC prototype stores this, and exports it through **Export JSON**. The iPhone app exports the same format from **Export problem (JSON)**, with its climbing history added:

```json
{
  "format": "commit.saved-problem",
  "format_version": 1,
  "id": "…",
  "name": "Purple · left",
  "status": "trying",
  "color_label": "purple",
  "photo": { "name": "wall.jpg", "width": 3024, "height": 4032, "synthetic": false },
  "analysis": { "…": "the AnalysisDocument snapshot" },
  "confirmed": {
    "source_problem_id": "problem-002",
    "hold_ids": ["hold-004", "hold-007", "manual-001"],
    "start_hold_ids": ["hold-030"],
    "finish_hold_ids": ["hold-004"],
    "manual_holds": [{ "id": "manual-001", "bbox": { "x": 0.4, "y": 0.1, "width": 0.03, "height": 0.02 } }],
    "wall_style": "overhang",
    "top_out": false
  },
  "edits": [{ "op": "remove_hold", "hold_id": "hold-011", "at": "2026-12-15T21:00:00Z" }],
  "reference": { "…": "same holds in evaluate.py reference format" }
}
```

- `confirmed.top_out` is optional. When it is missing, read it as `false`. Setting it adds a `set_top_out` edit.
- `reference` is a one-problem reference with `complete: false`, so `vision.evaluate` scores recall and corrections, not precision. Pass the whole export to `--reference`, or put `NAME.problem.json` in a `--photos` folder. From the app, `reference.photo` is the file name that **Share photo** gives the upright JPEG, so the two files pair up.
- App exports also carry:

  | Field | Contents |
  | --- | --- |
  | `exported_from` | `"commit-mobile"` |
  | `version` | Number of the current version |
  | `attempts` | Outcome, difficulty, last hold, note, version climbed |
  | `notes` | Notes on the problem |
  | `cues` | Cue id, the hold and difficulty it answered, and feedback: `helped`, `no`, `skipped` or `null` |
  | `my_beta` | `null`, or the climber's kept or recorded sequence |

  `my_beta` has `source` (`suggested` or `climber`), `reach` and `version_id`. Its `states` is a list of `{LH, RH, LF, RF}` hold ids, where a foot may be `null` (smearing).

The app stores all of this in SQLite (`mobile/src/db/migrations.ts`):

| Table | Contents |
| --- | --- |
| `projects` | Name, status and photo |
| `analysis_snapshots` | The analysis document exactly as received |
| `problem_versions` | `confirmed` (including `top_out`) and `edits`. Every correction adds a new version. |
| `attempts` | Each attempt, linked to the version climbed |
| `notes` | Notes on the problem |
| `cues` | Each cue shown and whether it helped |
| `betas` | One saved beta per problem |
