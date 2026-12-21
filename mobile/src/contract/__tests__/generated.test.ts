/**
 * @jest-environment node
 */
// The TypeScript types are generated from contracts/analysis.schema.json. Fail if they drift, as the
// Python side does for the schema itself. Fix with: npm run contract:types
import { readFileSync } from 'fs';
import { compileFromFile } from 'json-schema-to-typescript';
import { join } from 'path';

const mobile = join(__dirname, '..', '..', '..');

it('src/contract/analysis.generated.ts matches the schema (npm run contract:types)', async () => {
  const committed = readFileSync(join(mobile, 'src/contract/analysis.generated.ts'), 'utf8');
  const banner = committed.split('\n')[0];
  // jest-expo defines `window`, which sends the schema parser down its browser path. Hide it for this call.
  const globals = globalThis as { window?: unknown };
  const savedWindow = globals.window;
  delete globals.window;
  let fresh: string;
  try {
    fresh = await compileFromFile(join(mobile, '..', 'contracts', 'analysis.schema.json'), { bannerComment: banner });
  } finally {
    globals.window = savedWindow;
  }
  expect(committed.replace(/\r\n/g, '\n')).toBe(fresh);
}, 30_000);
