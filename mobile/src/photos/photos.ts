// Photos: normalise orientation once, keep project photos in the app's documents, store relative paths
// (the absolute container path changes between installs). Thumbnails are crops around the problem.
import { Directory, File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';

import { unionBox, type Box } from '@/wall/geometry';

/** Longest side kept for analysis and storage. Small footholds need the detail; 4096 keeps 12 MP photos whole. */
export const MAX_PHOTO_SIDE = 4096;

export interface PreparedPhoto {
  uri: string;
  name: string;
  width: number;
  height: number;
}

/**
 * Make an upright JPEG from a camera or library photo. Rendering through the image manipulator applies
 * the EXIF orientation to the pixels, converts HEIC, and gives the exact size the overlay must use.
 */
export async function prepareUprightPhoto(uri: string, name: string): Promise<PreparedPhoto> {
  const rendered = await ImageManipulator.manipulate(uri).renderAsync();
  let image = rendered;
  const longest = Math.max(rendered.width, rendered.height);
  if (longest > MAX_PHOTO_SIDE) {
    const scale = MAX_PHOTO_SIDE / longest;
    image = await ImageManipulator.manipulate(rendered)
      .resize({ width: Math.round(rendered.width * scale), height: Math.round(rendered.height * scale) })
      .renderAsync();
  }
  const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.92 });
  const jpegName = `${name.replace(/\.[^.]+$/, '') || 'wall'}.jpg`;
  return { uri: saved.uri, name: jpegName, width: saved.width, height: saved.height };
}

const projectDirectory = (projectId: string) => new Directory(Paths.document, 'projects', projectId);

/** Absolute URI for a path stored relative to the documents directory. */
export function resolveStoredPath(relativePath: string): string {
  return new File(Paths.document, relativePath).uri;
}

/** Copy a photo into the project's folder. Returns the relative path to store. */
export async function storeProjectPhoto(projectId: string, sourceUri: string): Promise<string> {
  const directory = projectDirectory(projectId);
  directory.create({ intermediates: true, idempotent: true });
  const target = new File(directory, 'photo.jpg');
  if (target.exists) target.delete();
  await new File(sourceUri).copy(target);
  return `projects/${projectId}/photo.jpg`;
}

/** A small crop around the problem's holds for the Projects list, one per saved version. Returns the relative path. */
export async function makeThumbnail(projectId: string, versionId: string, photo: { uri: string; width: number; height: number }, boxes: Box[]): Promise<string | null> {
  if (!boxes.length) return null;
  const box = unionBox(boxes, 0.03);
  const originX = Math.min(photo.width - 1, Math.max(0, Math.floor(box.x * photo.width)));
  const originY = Math.min(photo.height - 1, Math.max(0, Math.floor(box.y * photo.height)));
  // Rounding must never push the crop past the photo's edge.
  const crop = {
    originX,
    originY,
    width: Math.max(1, Math.min(photo.width - originX, Math.round(box.width * photo.width))),
    height: Math.max(1, Math.min(photo.height - originY, Math.round(box.height * photo.height))),
  };
  const scale = 256 / Math.max(crop.width, crop.height);
  const rendered = await ImageManipulator.manipulate(photo.uri)
    .crop(crop)
    .resize({ width: Math.max(1, Math.round(crop.width * Math.min(1, scale))) })
    .renderAsync();
  const saved = await rendered.saveAsync({ format: SaveFormat.JPEG, compress: 0.8 });
  const directory = projectDirectory(projectId);
  directory.create({ intermediates: true, idempotent: true });
  const target = new File(directory, `thumb-${versionId}.jpg`);
  if (target.exists) target.delete();
  await new File(saved.uri).move(target);
  return `projects/${projectId}/thumb-${versionId}.jpg`;
}

/** Delete a project's photo and thumbnails. */
export function deleteProjectFiles(projectId: string): void {
  const directory = projectDirectory(projectId);
  if (directory.exists) directory.delete();
}
