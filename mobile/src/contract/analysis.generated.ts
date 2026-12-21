/* Generated from contracts/analysis.schema.json by `npm run contract:types`. Do not edit by hand. */

export type SchemaVersion = "1.2";
/**
 * Upright (EXIF-corrected) width in pixels
 */
export type Width = number;
/**
 * Upright (EXIF-corrected) height in pixels
 */
export type Height = number;
export type Orientation = "upright";
export type CoordinateSpace = "normalized";
export type X = number;
export type Y = number;
export type Width1 = number;
export type Height1 = number;
export type Id = string;
export type Version = string;
/**
 * recorded = imported JSON, heuristic = built-in colour detector, onnx = learned model
 */
export type Kind = "recorded" | "heuristic" | "onnx";
/**
 * True when detection ran in this process
 */
export type InferencePerformedLocally = boolean;
export type ScoreSemantics = "probability" | "heuristic" | "recorded" | "none";
export type License = string | null;
export type Source = string | null;
export type Id1 = string;
/**
 * Outline as [x, y] fractions; null when only a box is known
 */
export type Polygon = [number, number][] | null;
export type X1 = number;
export type Y1 = number;
/**
 * Outline (or box) area as a fraction of the image area
 */
export type Area = number;
/**
 * red, orange, yellow, green, teal, blue, purple, pink, brown, white, grey or black
 */
export type Label = string;
export type Neutral = boolean;
/**
 * @minItems 3
 * @maxItems 3
 */
export type Rgb = [number, number, number];
/**
 * OpenCV H 0-179, S 0-255, V 0-255
 *
 * @minItems 3
 * @maxItems 3
 */
export type Hsv = [number, number, number];
export type HueSpread = number;
export type Confidence = number;
export type SampleSource = "mask" | "bbox_interior";
export type ChalkLikely = boolean;
export type BackgroundContaminationLikely = boolean;
export type DetectionScore = number | null;
export type IsVolume = boolean;
export type Source1 = "detector" | "recorded" | "manual";
export type DetectorClass = string | null;
export type Flags = string[];
export type ProblemIds = string[];
export type Holds = Hold[];
export type Id2 = string;
/**
 * Short label such as "Purple · left"
 */
export type DisplayName = string;
export type ColorLabel = string;
/**
 * @minItems 3
 * @maxItems 3
 */
export type ColorRgb = [number, number, number];
export type HoldIds = string[];
export type AmbiguousHoldIds = string[];
export type SharedHoldIds = string[];
/**
 * Heuristic grouping confidence, separate from detection scores
 */
export type ConfidenceGrouping = number;
export type Flags1 = string[];
/**
 * Ask the climber for start and finish before trusting membership
 */
export type NeedsStartFinish = boolean;
export type PositionLabel = "left" | "centre" | "right";
export type Problems = Problem[];
export type Warnings = string[];

/**
 * Proposed holds and problems for one photo. Proposals, not confirmed routes.
 */
export interface AnalysisDocument {
  schema_version?: SchemaVersion;
  image: ImageInfo;
  /**
   * Part of the photo that was analysed (the climber's crop); null means the whole photo. Coordinates everywhere else are still fractions of the whole upright photo.
   */
  region?: Box | null;
  model: ModelInfo;
  holds: Holds;
  problems: Problems;
  warnings?: Warnings;
  timings_ms?: TimingsMs;
}
export interface ImageInfo {
  width: Width;
  height: Height;
  orientation?: Orientation;
  coordinate_space?: CoordinateSpace;
}
/**
 * Axis-aligned box as fractions of the upright original image.
 */
export interface Box {
  x: X;
  y: Y;
  width: Width1;
  height: Height1;
}
export interface ModelInfo {
  id: Id;
  version: Version;
  kind: Kind;
  inference_performed_locally: InferencePerformedLocally;
  score_semantics: ScoreSemantics;
  license?: License;
  source?: Source;
  parameters?: Parameters;
}
export interface Parameters {
  [k: string]: unknown;
}
export interface Hold {
  id: Id1;
  bbox: Box;
  polygon?: Polygon;
  center: Point;
  area: Area;
  color: HoldColor;
  detection_score?: DetectionScore;
  is_volume: IsVolume;
  source: Source1;
  detector_class?: DetectorClass;
  flags?: Flags;
  problem_ids?: ProblemIds;
}
export interface Point {
  x: X1;
  y: Y1;
}
export interface HoldColor {
  label: Label;
  neutral: Neutral;
  rgb: Rgb;
  hsv: Hsv;
  hue_spread: HueSpread;
  confidence: Confidence;
  sample_source: SampleSource;
  chalk_likely: ChalkLikely;
  background_contamination_likely: BackgroundContaminationLikely;
}
export interface Problem {
  id: Id2;
  display_name: DisplayName;
  color_label: ColorLabel;
  color_rgb: ColorRgb;
  hold_ids: HoldIds;
  ambiguous_hold_ids: AmbiguousHoldIds;
  shared_hold_ids: SharedHoldIds;
  confidence_grouping: ConfidenceGrouping;
  flags: Flags1;
  needs_start_finish: NeedsStartFinish;
  bbox: Box;
  position_label: PositionLabel;
}
export interface TimingsMs {
  [k: string]: number;
}
