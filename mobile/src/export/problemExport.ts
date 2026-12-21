// Export a saved problem as JSON in the PC prototype's format (contracts/README.md "Saved problem"),
// with its climbing history. The `reference` block is what `python -m vision.evaluate` reads, so
// problems marked on the phone can measure the detector on real photos.
import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

import type { ProjectDetail } from '@/db/repository';
import { safeFileName } from '@/lib/format';
import { resolveStoredPath } from '@/photos/photos';
import { allHolds } from '@/session/holds';

/** The file name Share photo gives the photo. The export's reference names the same file, so the two
 * pair up in a folder for evaluate.py (camera photos are all called wall.jpg, so the original name won't do). */
export function exportPhotoName(projectName: string): string {
  return `${safeFileName(projectName)}.jpg`;
}

function exportsDirectory(): Directory {
  const directory = new Directory(Paths.cache, 'exports');
  directory.create({ intermediates: true, idempotent: true });
  return directory;
}

export function referenceDocument(detail: Pick<ProjectDetail, 'analysis' | 'version' | 'project'>) {
  const { analysis, version, project } = detail;
  const holds = new Map(allHolds(analysis, version.manual_holds).map((hold) => [hold.id, hold]));
  return {
    description: `Reference marks for "${project.name}" from Commit on iPhone. Only this problem is marked, so use corrections per problem, not hold precision.`,
    /** Share photo in the app saves this exact upright JPEG under this name. */
    photo: exportPhotoName(project.name),
    /** Only one problem is marked, so evaluate.py scores recall and corrections but not precision. */
    complete: false,
    region: analysis.region ?? null,
    image_size: { width: analysis.image.width, height: analysis.image.height },
    coordinate_space: 'normalized',
    holds: version.hold_ids
      .map((id) => holds.get(id))
      .filter((hold) => hold !== undefined)
      .map(({ id, bbox, is_volume }) => ({ id, bbox: [bbox.x, bbox.y, bbox.x + bbox.width, bbox.y + bbox.height], is_volume: Boolean(is_volume) })),
    problems: [{ id: safeFileName(project.name).toLowerCase(), hold_ids: [...version.hold_ids] }],
  };
}

export function buildProblemExport(detail: ProjectDetail) {
  const { project, analysis, version, attempts, notes, cues, myBeta } = detail;
  return {
    format: 'commit.saved-problem',
    format_version: 1,
    exported_from: 'commit-mobile',
    id: project.id,
    name: project.name,
    status: project.status,
    color_label: project.color_label,
    photo: { name: project.photo_name, width: project.photo_width, height: project.photo_height, synthetic: project.synthetic },
    analysis,
    version: version.number,
    confirmed: {
      source_problem_id: version.source_problem_id,
      hold_ids: version.hold_ids,
      start_hold_ids: version.start_hold_ids,
      finish_hold_ids: version.finish_hold_ids,
      manual_holds: version.manual_holds,
      wall_style: version.wall_style,
      top_out: version.top_out,
    },
    edits: version.edits,
    attempts,
    notes,
    cues,
    my_beta: myBeta ? { source: myBeta.source, reach: myBeta.reach, states: myBeta.states, version_id: myBeta.version_id } : null,
    reference: referenceDocument(detail),
    created_at: project.created_at,
    updated_at: project.updated_at,
  };
}

/** Write the export to the cache and open the share sheet (Save to Files, AirDrop, Mail). */
export async function shareProblem(detail: ProjectDetail): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing is not available on this device.');
  const file = new File(exportsDirectory(), `${safeFileName(detail.project.name)}.problem.json`);
  if (file.exists) file.delete();
  file.create();
  file.write(`${JSON.stringify(buildProblemExport(detail), null, 2)}\n`);
  await Sharing.shareAsync(file.uri, { mimeType: 'application/json', UTI: 'public.json', dialogTitle: `Export ${detail.project.name}` });
}

/** Share the stored upright photo, without overlays, named to match the export. */
export async function sharePhoto(detail: ProjectDetail): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing is not available on this device.');
  const file = new File(exportsDirectory(), exportPhotoName(detail.project.name));
  if (file.exists) file.delete();
  await new File(resolveStoredPath(detail.project.photo_path)).copy(file);
  await Sharing.shareAsync(file.uri, { mimeType: 'image/jpeg', UTI: 'public.jpeg', dialogTitle: detail.project.name });
}
