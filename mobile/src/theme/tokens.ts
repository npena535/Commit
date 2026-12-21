// DESIGN.md "Visual system" as one shared token file. Tracking is in points: em × font size.

export const colors = {
  /** Primary type, selected chips. */
  ink: '#0C0A09',
  /** Camera surround, dark screens behind the photo. */
  night: '#0A0A0A',
  /** Sheets and light surfaces. */
  paper: '#FDFDFD',
  /** Notes, segmented-control track, tags. */
  surface: '#F4F1EC',
  /** 1 pt hairline borders and dividers. */
  line: '#E3E1DD',
  /** Secondary copy; the only grey allowed on Surface. */
  text2: '#57534E',
  /** Detail and metadata on Paper only. */
  text3: '#79716B',
  /** Primary action, current move badge, selected control. */
  commit: '#DD2773',
  /** Pressed state for the pink button: darker, never lighter or translucent. */
  commitPressed: '#B81E5F',
  /** Text on pink, photo outlines. */
  white: '#FFFFFF',
  sentText: '#166534',
  sentBackground: '#E7F6EC',
  /** Translucent Night for controls floating over the photo. */
  nightGlass: 'rgba(10, 10, 10, 0.55)',
  hairlineOnPhoto: 'rgba(255, 255, 255, 0.22)',
} as const;

export const fonts = {
  regular: 'Geist-Regular',
  medium: 'Geist-Medium',
  /** On-photo labels only (S, F, LH, move numbers). */
  bold: 'Geist-Bold',
} as const;

export const type = {
  display: { fontFamily: fonts.medium, fontSize: 36, lineHeight: 40, letterSpacing: -1.6 },
  heading: { fontFamily: fonts.medium, fontSize: 24, lineHeight: 30, letterSpacing: -0.85 },
  body: { fontFamily: fonts.regular, fontSize: 17, lineHeight: 24, letterSpacing: -0.35 },
  action: { fontFamily: fonts.medium, fontSize: 17, lineHeight: 22, letterSpacing: -0.35 },
  detail: { fontFamily: fonts.regular, fontSize: 14, lineHeight: 20, letterSpacing: -0.28 },
  detailMedium: { fontFamily: fonts.medium, fontSize: 14, lineHeight: 20, letterSpacing: -0.28 },
  wordmark: { fontFamily: fonts.medium, fontSize: 20, lineHeight: 24, letterSpacing: -1 },
} as const;

export type TypeVariant = keyof typeof type;

export const space = {
  unit: 4,
  /** Screen margins. */
  margin: 20,
  /** Gap between controls. */
  gap: 12,
} as const;

export const radius = {
  /** Buttons, chips and notes. */
  control: 10,
  sheet: 16,
  tag: 4,
} as const;

export const size = {
  primaryButton: 52,
  /** Minimum tap area. */
  tap: 44,
  hairline: 1,
} as const;
