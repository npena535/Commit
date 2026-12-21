// Load a saved problem and reload it whenever its screen comes back into view, since attempts,
// cues, beta and edited holds are saved on other screens.
import { useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useState } from 'react';

import { allHolds } from '@/session/holds';
import type { OutlineHold } from '@/wall/geometry';

import { getProject, type ProjectDetail } from './repository';

export interface LoadedProject extends ProjectDetail {
  /** Every hold the version can refer to: detected plus added by hand. */
  holds: OutlineHold[];
  /** The confirmed holds of the current version. */
  climbed: OutlineHold[];
  confirmed: ReadonlySet<string>;
}

/** undefined while loading, null when the problem no longer exists. */
export function useProject(id: string | undefined): { project: LoadedProject | null | undefined; reload: () => Promise<void> } {
  const db = useSQLiteContext();
  const [detail, setDetail] = useState<ProjectDetail | null | undefined>(undefined);

  const reload = useCallback(async () => {
    if (!id) {
      setDetail(null);
      return;
    }
    try {
      setDetail(await getProject(db, id));
    } catch {
      setDetail(null);
    }
  }, [db, id]);

  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload]),
  );

  const project = useMemo<LoadedProject | null | undefined>(() => {
    if (!detail) return detail;
    const holds = allHolds(detail.analysis, detail.version.manual_holds);
    const confirmed = new Set(detail.version.hold_ids);
    return { ...detail, holds, climbed: holds.filter((hold) => confirmed.has(hold.id)), confirmed };
  }, [detail]);

  return { project, reload };
}
