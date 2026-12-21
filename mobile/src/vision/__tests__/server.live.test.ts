/**
 * @jest-environment ./src/test-utils/node-fetch-environment.js
 */
// Opt-in check of the app's HTTP adapter and contract validation against a running vision server.
// Skipped unless COMMIT_VISION_URL is set. In Git Bash, with `./demo.sh --no-browser` running:
//   COMMIT_VISION_URL=http://127.0.0.1:8765 npx jest server.live
// Uses the synthetic sample wall, so no private photo leaves the computer.
import { readFileSync } from 'fs';
import { join } from 'path';

import { climbingHoldIds } from '@/session/draft';
import { orderFromBottom } from '@/session/holds';

import { createHttpAdapter } from '../http';

jest.mock('expo-file-system', () => ({ File: class {} }));

const url = process.env.COMMIT_VISION_URL;
const live = url ? describe : describe.skip;

/** Node's own networking, kept by the test environment (the React Native test setup stubs it). */
const node = (globalThis as unknown as { nodeFetch: { fetch: typeof fetch; FormData: typeof FormData; Blob: typeof Blob } }).nodeFetch;

live('the running vision server', () => {
  const bytes = readFileSync(join(__dirname, '..', '..', '..', 'assets', 'sample', 'synthetic-wall.jpg'));
  const photo = { uri: 'file:///synthetic-wall.jpg', name: 'synthetic-wall.jpg', width: 1200, height: 1500 };
  const adapter = createHttpAdapter(url ?? '', {
    fetch: node.fetch,
    filePart: () => new node.Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }),
  });

  beforeAll(() => {
    // The adapter builds its upload with the global FormData, as on the phone.
    globalThis.FormData = node.FormData;
  });

  it('answers the health check in a format this app reads', async () => {
    const health = await adapter.health();
    expect(health.schema_version).toMatch(/^1\./);
    expect(health.detectors.find((item) => item.id === health.default_detector)?.available).toBe(true);
  });

  it('analyses the sample wall, then outlines a tapped hold and narrows a problem', async () => {
    const { analysis, outlineKey } = await adapter.analyse(photo, { region: null });
    expect(analysis.image).toMatchObject({ width: 1200, height: 1500, orientation: 'upright', coordinate_space: 'normalized' });
    expect(analysis.holds.length).toBeGreaterThan(0);
    expect(outlineKey).toBeTruthy();

    const hold = analysis.holds[0];
    const outlined = await adapter.outline!(outlineKey!, { point: hold.center });
    for (const value of [outlined.bbox.x, outlined.bbox.y, outlined.bbox.x + outlined.bbox.width, outlined.bbox.y + outlined.bbox.height]) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }

    const problem = analysis.problems.find((item) => climbingHoldIds(item, analysis).length >= 2);
    expect(problem).toBeDefined();
    const ordered = orderFromBottom(analysis.holds.filter((item) => climbingHoldIds(problem!, analysis).includes(item.id)));
    const refined = await adapter.refine!(analysis, problem!.id, [ordered[0].id], [ordered[ordered.length - 1].id]);
    expect(refined.hold_ids).toEqual(expect.arrayContaining([ordered[0].id, ordered[ordered.length - 1].id]));
    for (const id of refined.hold_ids) expect(problem!.hold_ids).toContain(id);
  }, 180_000);

  it('analyses only the framed region and keeps coordinates relative to the whole photo', async () => {
    const region = { x: 0.1, y: 0.2, width: 0.5, height: 0.6 };
    const { analysis } = await adapter.analyse(photo, { region });
    expect(analysis.region).toEqual(region);
    for (const hold of analysis.holds) {
      expect(hold.center.x).toBeGreaterThanOrEqual(region.x - 0.01);
      expect(hold.center.x).toBeLessThanOrEqual(region.x + region.width + 0.01);
      expect(hold.center.y).toBeGreaterThanOrEqual(region.y - 0.01);
      expect(hold.center.y).toBeLessThanOrEqual(region.y + region.height + 0.01);
    }
  }, 180_000);
});
