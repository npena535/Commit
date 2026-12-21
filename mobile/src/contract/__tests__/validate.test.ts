import { readFileSync } from 'fs';
import { join } from 'path';

import { ContractError, parseAnalysis } from '../validate';

const root = join(__dirname, '..', '..', '..', '..');
const readJson = (path: string) => JSON.parse(readFileSync(join(root, path), 'utf8'));
const example = () => readJson('contracts/examples/synthetic-wall.analysis.json');
type Doc = ReturnType<typeof example>;

describe('analysis contract', () => {
  it('accepts the shared example from contracts/', () => {
    const analysis = parseAnalysis(example());
    expect(analysis.image).toMatchObject({ width: 1200, height: 1500 });
    expect(analysis.holds.length).toBeGreaterThan(10);
    expect(analysis.region).toBeNull();
  });

  it('the bundled sample is the same file as contracts/examples (run npm run sample:sync after changing it)', () => {
    expect(readJson('mobile/assets/sample/synthetic-wall.analysis.json')).toEqual(example());
  });

  it('the bundled sample photo has the size the sample analysis was made for', () => {
    // JPEG: find the start-of-frame marker and read its height and width.
    const bytes = readFileSync(join(root, 'mobile/assets/sample/synthetic-wall.jpg'));
    let offset = 2;
    let size: { width: number; height: number } | null = null;
    while (offset < bytes.length) {
      const marker = bytes[offset + 1];
      const length = bytes.readUInt16BE(offset + 2);
      if (marker >= 0xc0 && marker <= 0xc2) {
        size = { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) };
        break;
      }
      offset += 2 + length;
    }
    expect(size).toEqual({ width: example().image.width, height: example().image.height });
  });

  it.each([
    ['a hold outside the photo', (doc: Doc) => (doc.holds[0].bbox.x = 1.4), /holds\[0\]\.bbox\.x is 1.4/],
    ['a polygon point outside the photo', (doc: Doc) => (doc.holds[0].polygon = [[0, 0], [2, 0], [0, 1]]), /polygon\[1\]\[0\]/],
    ['a problem naming a hold that does not exist', (doc: Doc) => doc.problems[0].hold_ids.push('hold-999'), /refers to hold-999/],
    ['repeated hold IDs', (doc: Doc) => (doc.holds[1].id = doc.holds[0].id), /repeats the ID/],
    ['a missing image size', (doc: Doc) => delete doc.image.width, /image has no valid width/],
    ['a future major version', (doc: Doc) => (doc.schema_version = '2.0'), /format 2.0/],
    ['holds that are not a list', (doc: Doc) => (doc.holds = {}), /holds is not a list/],
  ])('rejects %s with a clear message', (_label, corrupt, message) => {
    const doc = example();
    corrupt(doc);
    expect(() => parseAnalysis(doc)).toThrow(ContractError);
    expect(() => parseAnalysis(doc)).toThrow(message);
  });

  it('accepts an empty analysis (no holds found) and newer minor versions', () => {
    const doc = { ...example(), holds: [], problems: [], schema_version: '1.9' };
    expect(parseAnalysis(doc).holds).toEqual([]);
  });

  it('rejects things that are not analyses at all', () => {
    expect(() => parseAnalysis(null)).toThrow('not a JSON object');
    expect(() => parseAnalysis([1, 2])).toThrow('not a JSON object');
  });
});
