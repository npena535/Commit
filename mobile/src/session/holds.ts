// Naming holds for people: numbered from the bottom of the wall up (the way a problem is climbed),
// with a spoken position, for the accessible list and attempt history.
import type { AnalysisDocument } from '@/contract/validate';
import { type OutlineHold, positionLabel } from '@/wall/geometry';

import type { ManualHold } from './draft';

/** Bottom of the wall first; left to right on the same level. */
export function orderFromBottom<T extends OutlineHold>(holds: readonly T[]): T[] {
  return [...holds].sort((a, b) => b.center.y - a.center.y || a.center.x - b.center.x);
}

/** Hold number (1 = lowest) for each ID among the given holds. */
export function holdNumbers(holds: readonly OutlineHold[]): Map<string, number> {
  return new Map(orderFromBottom(holds).map((hold, index) => [hold.id, index + 1]));
}

/** All holds a saved or in-progress problem can refer to: detected plus added by hand. */
export function allHolds(analysis: Pick<AnalysisDocument, 'holds'>, manualHolds: readonly ManualHold[]): OutlineHold[] {
  return [...analysis.holds, ...manualHolds];
}

/** "Hold 3, upper left, volume, added by you". */
export function describeHold(hold: OutlineHold & { source?: string }, number: number | undefined, uncertain = false): string {
  const extras = [hold.is_volume ? 'volume' : null, hold.source === 'manual' ? 'added by you' : null, uncertain ? 'uncertain' : null].filter(Boolean);
  return [`Hold ${number ?? '?'}`, positionLabel(hold.center), ...extras].join(', ');
}
