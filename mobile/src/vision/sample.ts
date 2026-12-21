// The sample wall: a synthetic image and the analysis the PC prototype's built-in colour detector
// recorded for it (contracts/examples). Works offline. Always shown as a sample, never as live analysis.
import { Asset } from 'expo-asset';

import { parseAnalysis } from '@/contract/validate';

import type { AnalysisAdapter, PhotoForAnalysis } from './adapter';

const SAMPLE_IMAGE = require('../../assets/sample/synthetic-wall.jpg');
const SAMPLE_ANALYSIS: unknown = require('../../assets/sample/synthetic-wall.analysis.json');

export const SAMPLE_PHOTO_NAME = 'synthetic-wall.jpg';

/** The bundled sample photo as a local file. */
export async function loadSamplePhoto(): Promise<PhotoForAnalysis> {
  const asset = Asset.fromModule(SAMPLE_IMAGE);
  await asset.downloadAsync();
  if (!asset.localUri || !asset.width || !asset.height) throw new Error('The sample wall could not be loaded.');
  return { uri: asset.localUri, name: SAMPLE_PHOTO_NAME, width: asset.width, height: asset.height };
}

export const sampleAdapter: AnalysisAdapter = {
  kind: 'sample',
  sendsPhoto: false,
  destination: 'nowhere: the sample analysis is bundled with the app',
  async analyse() {
    return { analysis: parseAnalysis(SAMPLE_ANALYSIS), outlineKey: null };
  },
};
