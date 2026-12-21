// Choosing and recording cues for a saved problem: the planner gives the move that stopped the
// climber, the library gives the cue, and each cue shown is saved so the next attempt can ask
// whether it helped.
import { useSQLiteContext } from 'expo-sqlite';
import { useState } from 'react';

import { recordCue } from '@/db/repository';
import type { LoadedProject } from '@/db/useProject';
import { newId } from '@/lib/format';

import { chooseCues, type Cue, stuckMove } from './cues';
import { betaInputFor, planBeta } from './planner';

export interface CueSession {
  cue: Cue;
  /** Ranked alternatives, for "Another idea". */
  options: Cue[];
  index: number;
}

/** Rank cues for where the climber got stuck. Runs the planner, so call it from an event, not render. */
export function rankCues(project: LoadedProject, lastHoldId: string | null, difficulty: string | null): Cue[] {
  const { input } = betaInputFor(project.climbed, project.version, { width: project.project.photo_width, height: project.project.photo_height });
  const plan = lastHoldId ? planBeta(input) : null;
  const move = stuckMove(lastHoldId, plan, project.climbed, { width: project.project.photo_width, height: project.project.photo_height });
  const history = project.cues.map((item) => ({ cueId: item.cue_id, feedback: item.feedback }));
  return chooseCues({ difficulty, wallStyle: project.version.wall_style, move }, history);
}

export function useCueSession(project: LoadedProject | null | undefined) {
  const db = useSQLiteContext();
  const [session, setSession] = useState<CueSession | null>(null);

  const save = async (cue: Cue, input: { lastHoldId: string | null; difficulty: string | null; attemptId: string | null }) => {
    if (!project) return;
    await recordCue(db, {
      id: newId(),
      projectId: project.project.id,
      versionId: project.version.id,
      attemptId: input.attemptId,
      cueId: cue.id,
      holdId: input.lastHoldId,
      difficulty: input.difficulty,
      now: new Date().toISOString(),
    });
  };

  /** Pick and record the best cue. */
  const start = async (input: { lastHoldId: string | null; difficulty: string | null; attemptId: string | null }) => {
    if (!project) return;
    const options = rankCues(project, input.lastHoldId, input.difficulty);
    setSession({ cue: options[0], options, index: 0 });
    await save(options[0], input);
  };

  /** Show and record the next idea, wrapping round at the end. */
  const another = async (input: { lastHoldId: string | null; difficulty: string | null; attemptId: string | null }) => {
    if (!session) return;
    const index = (session.index + 1) % session.options.length;
    const cue = session.options[index];
    setSession({ ...session, cue, index });
    await save(cue, input);
  };

  return { session, start, another };
}
