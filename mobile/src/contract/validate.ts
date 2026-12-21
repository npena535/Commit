// Runtime checks for an analysis document before the app trusts it (TECH_STACK.md: "Validate the
// response on the phone"). The types come from contracts/analysis.schema.json; this checks the parts
// the app depends on, so a bad or out-of-date server fails with a clear message instead of a crash.
import type { AnalysisDocument, Box, Hold, Problem } from './analysis.generated';

export type { AnalysisDocument, Box, Hold, HoldColor, ModelInfo, Problem } from './analysis.generated';

/** Major version the app understands. Minor versions only add optional fields. */
export const SUPPORTED_SCHEMA_MAJOR = 1;

export class ContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContractError';
  }
}

type Json = Record<string, unknown>;

const EPSILON = 1e-6;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail(path: string, problem: string): never {
  throw new ContractError(`Analysis ${path} ${problem}`);
}

function fraction(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(path, 'is not a number');
  if (value < -EPSILON || value > 1 + EPSILON) fail(path, `is ${value}, outside 0–1`);
  return value;
}

function box(value: unknown, path: string): Box {
  if (!isObject(value)) fail(path, 'is missing');
  const x = fraction(value.x, `${path}.x`);
  const y = fraction(value.y, `${path}.y`);
  const width = fraction(value.width, `${path}.width`);
  const height = fraction(value.height, `${path}.height`);
  if (x + width > 1 + 1e-3 || y + height > 1 + 1e-3) fail(path, 'extends past the photo');
  return { x, y, width, height };
}

function stringList(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) fail(path, 'is not a list of IDs');
  return value as string[];
}

function rgb(value: unknown, path: string): void {
  if (!Array.isArray(value) || value.length !== 3 || value.some((c) => typeof c !== 'number' || c < 0 || c > 255)) {
    fail(path, 'is not an RGB triple');
  }
}

function checkHold(value: unknown, index: number): Hold {
  const path = `holds[${index}]`;
  if (!isObject(value)) fail(path, 'is not an object');
  if (typeof value.id !== 'string' || !value.id) fail(`${path}.id`, 'is missing');
  box(value.bbox, `${path}.bbox`);
  if (!isObject(value.center)) fail(`${path}.center`, 'is missing');
  fraction(value.center.x, `${path}.center.x`);
  fraction(value.center.y, `${path}.center.y`);
  fraction(value.area, `${path}.area`);
  if (typeof value.is_volume !== 'boolean') fail(`${path}.is_volume`, 'is not true or false');
  if (value.polygon != null) {
    if (!Array.isArray(value.polygon)) fail(`${path}.polygon`, 'is not a list of points');
    value.polygon.forEach((point, pointIndex) => {
      if (!Array.isArray(point) || point.length !== 2) fail(`${path}.polygon[${pointIndex}]`, 'is not an [x, y] pair');
      fraction(point[0], `${path}.polygon[${pointIndex}][0]`);
      fraction(point[1], `${path}.polygon[${pointIndex}][1]`);
    });
  }
  if (!isObject(value.color)) fail(`${path}.color`, 'is missing');
  if (typeof value.color.label !== 'string') fail(`${path}.color.label`, 'is missing');
  rgb(value.color.rgb, `${path}.color.rgb`);
  if (value.detection_score != null) fraction(value.detection_score, `${path}.detection_score`);
  return value as unknown as Hold;
}

function checkProblem(value: unknown, index: number, holdIds: Set<string>): Problem {
  const path = `problems[${index}]`;
  if (!isObject(value)) fail(path, 'is not an object');
  if (typeof value.id !== 'string' || !value.id) fail(`${path}.id`, 'is missing');
  if (typeof value.display_name !== 'string') fail(`${path}.display_name`, 'is missing');
  if (typeof value.color_label !== 'string') fail(`${path}.color_label`, 'is missing');
  rgb(value.color_rgb, `${path}.color_rgb`);
  for (const key of ['hold_ids', 'ambiguous_hold_ids', 'shared_hold_ids'] as const) {
    for (const id of stringList(value[key], `${path}.${key}`)) {
      if (!holdIds.has(id)) fail(`${path}.${key}`, `refers to ${id}, which is not a hold in this analysis`);
    }
  }
  if (typeof value.needs_start_finish !== 'boolean') fail(`${path}.needs_start_finish`, 'is not true or false');
  fraction(value.confidence_grouping, `${path}.confidence_grouping`);
  box(value.bbox, `${path}.bbox`);
  return value as unknown as Problem;
}

/** Check an analysis document and return it typed. Throws ContractError with the first problem found. */
export function parseAnalysis(value: unknown): AnalysisDocument {
  if (!isObject(value)) throw new ContractError('The analysis is not a JSON object.');
  const version = typeof value.schema_version === 'string' ? value.schema_version : '1.0';
  if (Number.parseInt(version, 10) !== SUPPORTED_SCHEMA_MAJOR) {
    throw new ContractError(`The server sent analysis format ${version}; this app reads ${SUPPORTED_SCHEMA_MAJOR}.x. Update the app or the server.`);
  }
  if (!isObject(value.image)) fail('image', 'is missing');
  const { width, height } = value.image;
  if (!Number.isInteger(width) || !Number.isInteger(height) || (width as number) <= 0 || (height as number) <= 0) {
    fail('image', 'has no valid width and height');
  }
  if (!isObject(value.model) || typeof value.model.id !== 'string') fail('model', 'is missing');
  if (value.region != null) box(value.region, 'region');
  if (!Array.isArray(value.holds)) fail('holds', 'is not a list');
  if (!Array.isArray(value.problems)) fail('problems', 'is not a list');

  const holds = value.holds.map(checkHold);
  const ids = new Set<string>();
  for (const hold of holds) {
    if (ids.has(hold.id)) fail('holds', `repeats the ID ${hold.id}`);
    ids.add(hold.id);
  }
  value.problems.forEach((problem, index) => checkProblem(problem, index, ids));

  return {
    ...(value as unknown as AnalysisDocument),
    region: (value.region as Box | null | undefined) ?? null,
    warnings: Array.isArray(value.warnings) ? (value.warnings as string[]) : [],
  };
}
