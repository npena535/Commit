// Screen flows rendered with Expo Router's in-memory router and the app's real SQL (Node's SQLite).
// The photo view is replaced by a list of hold buttons: gestures, the SVG overlay and the native image
// view cannot run in Jest, and their maths is covered by the wall tests. The camera, photo files and
// frame editor are stubbed for the same reason. Everything else is the real screen code: navigation,
// the sample analysis, checking holds, saving, attempts, cues and beta.
import { readFileSync } from 'fs';
import { join } from 'path';

import { Stack } from 'expo-router';
import { act, fireEvent, renderRouter, screen, testRouter, waitFor } from 'expo-router/testing-library';

import CheckScreen from '@/app/check';
import ScanScreen from '@/app/index';
import PickScreen from '@/app/pick';
import AttemptScreen from '@/app/project/[id]/attempt';
import BetaScreen from '@/app/project/[id]/beta';
import HintScreen from '@/app/project/[id]/hint';
import ProjectScreen from '@/app/project/[id]/index';
import RecordScreen from '@/app/project/[id]/record';
import ProjectsScreen from '@/app/projects';
import type { AnalysisDocument } from '@/contract/validate';
import { addAttempt, createProject, getBeta, getProject, listProjects, migrate, updateProject } from '@/db/repository';
import type { Confirmed } from '@/session/draft';
import { SessionProvider } from '@/session/SessionContext';
import { openTestDb } from '@/test-utils/nodeSqlite';
import { VisionProvider } from '@/vision/VisionContext';

let mockDb: ReturnType<typeof openTestDb>;

jest.mock('expo-sqlite', () => ({
  useSQLiteContext: () => mockDb,
  SQLiteProvider: ({ children }: { children: unknown }) => children,
}));

// Drawn inside the photo view, which is replaced below.
jest.mock('@/beta/BetaLayer', () => ({ BetaLayer: () => null }));

jest.setTimeout(30000);

jest.mock('@/photos/photos', () => ({
  resolveStoredPath: (path: string) => `file:///documents/${path}`,
  deleteProjectFiles: jest.fn(),
  storeProjectPhoto: async (projectId: string) => `projects/${projectId}/photo.jpg`,
  makeThumbnail: async () => null,
}));

jest.mock('expo-camera', () => ({
  CameraView: () => null,
  useCameraPermissions: () => [{ granted: true, canAskAgain: true }, async () => ({ granted: true })],
}));

jest.mock('@/ui/FrameEditor', () => ({ FrameEditor: () => null }));

// The bundled sample analysis is real; only the image file is stood in for.
jest.mock('@/vision/sample', () => ({
  ...jest.requireActual('@/vision/sample'),
  loadSamplePhoto: async () => ({ uri: 'file:///bundle/synthetic-wall.jpg', name: 'synthetic-wall.jpg', width: 1200, height: 1500 }),
}));

jest.mock('@/export/problemExport', () => ({
  shareProblem: jest.fn(async () => undefined),
  sharePhoto: jest.fn(async () => undefined),
}));

// One button per tappable hold stands in for tapping the photo.
jest.mock('@/wall/WallView', () => {
  const { createElement } = jest.requireActual<typeof import('react')>('react');
  const { Pressable, Text, View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    WallView: ({
      scene,
      onTapHold,
      accessibilityLabel,
    }: {
      scene: { holds: { id: string }[]; hittableIds?: Set<string> };
      onTapHold?: (hold: { id: string }) => void;
      accessibilityLabel: string;
    }) =>
      createElement(
        View,
        { accessibilityLabel },
        onTapHold
          ? scene.holds
              .filter((hold) => !scene.hittableIds || scene.hittableIds.has(hold.id))
              .map((hold) => createElement(Pressable, { key: hold.id, onPress: () => onTapHold(hold) }, createElement(Text, null, `photo ${hold.id}`)))
          : null,
      ),
  };
});

const analysis = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'contracts/examples/synthetic-wall.analysis.json'), 'utf8')) as AnalysisDocument;

// The sample's purple problem, climbed from hold-026 to hold-004, with a top-out.
const confirmed: Confirmed = {
  source_problem_id: 'problem-002',
  hold_ids: ['hold-004', 'hold-007', 'hold-011', 'hold-016', 'hold-021', 'hold-026', 'hold-030'],
  start_hold_ids: ['hold-026'],
  finish_hold_ids: ['hold-004'],
  manual_holds: [],
  wall_style: 'vertical',
  top_out: true,
};

function Layout() {
  return (
    <VisionProvider>
      <SessionProvider>
        <Stack screenOptions={{ headerShown: false }} />
      </SessionProvider>
    </VisionProvider>
  );
}

const routes = {
  _layout: Layout,
  index: ScanScreen,
  pick: PickScreen,
  check: CheckScreen,
  projects: ProjectsScreen,
  'project/[id]/index': ProjectScreen,
  'project/[id]/attempt': AttemptScreen,
  'project/[id]/hint': HintScreen,
  'project/[id]/beta': BetaScreen,
  'project/[id]/record': RecordScreen,
};

beforeEach(async () => {
  mockDb = openTestDb();
  await migrate(mockDb);
  await createProject(mockDb, {
    ids: { project: 'p1', snapshot: 's1', version: 'v1' },
    name: 'Purple corner',
    colorLabel: 'purple',
    photo: { path: 'projects/p1/photo.jpg', name: 'wall.jpg', width: 1200, height: 1500, synthetic: true },
    thumbnailPath: null,
    analysis,
    confirmed,
    edits: [],
    now: '2026-12-19T10:00:00.000Z',
  });
});

afterEach(() => mockDb.close());

/** Render the app's routes at a URL. renderRouter installs fake timers; the screens need the real clock
 * (planning runs after a paint, navigation runs in React transitions), so put it back. Tests then
 * navigate by pressing, so no screen schedules work while the fake clock is in place. */
async function open(url: string) {
  const result = await renderRouter(routes, { initialUrl: url });
  jest.useRealTimers();
  return result;
}

const slow = { timeout: 5000 };

/** Let timers and reloads the screen started finish. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 200)));

it('saves a problem from the sample wall: pick, check, mark start and finish, top-out, save', async () => {
  await open('/');
  await fireEvent.press(await screen.findByText('Try the sample wall (synthetic, no server)'));
  expect(await screen.findByText('Which one are you climbing?')).toBeOnTheScreen();

  await fireEvent.press(screen.getByText('Purple · left'));
  await fireEvent.press(screen.getByText('Check holds'));
  expect(await screen.findByText('7 holds selected')).toBeOnTheScreen();

  // Remove a hold, put it back with Undo.
  await fireEvent.press(screen.getByText('photo hold-011'));
  expect(screen.getByText('6 holds selected')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Undo' }));
  expect(screen.getByText('7 holds selected')).toBeOnTheScreen();

  await fireEvent.press(screen.getByText('Start'));
  await fireEvent.press(screen.getByText('photo hold-030'));
  await fireEvent.press(screen.getByText('Finish'));
  await fireEvent.press(screen.getByText('photo hold-004'));
  await fireEvent.press(screen.getByText('Overhang'));
  await fireEvent.press(screen.getByText('Top-out finish'));
  await fireEvent.press(screen.getByText('Save problem'));

  expect(await screen.findByText('Purple · Overhang · Top-out · 0 attempts', {}, slow)).toBeOnTheScreen();
  const projects = await listProjects(mockDb);
  const saved = projects.find((project) => project.name === 'Purple · left');
  expect(saved).toMatchObject({ color_label: 'purple', wall_style: 'overhang', top_out: true, synthetic: true });
  const detail = await getProject(mockDb, saved!.id);
  expect(detail?.version).toMatchObject({ start_hold_ids: ['hold-030'], finish_hold_ids: ['hold-004'], top_out: true });
  expect(detail?.version.hold_ids).toHaveLength(7);
});

it('opens a project on the route alone: hint and beta are offered, nothing is revealed', async () => {
  await open('/project/p1');
  expect(await screen.findByText('Purple corner')).toBeOnTheScreen();
  expect(screen.getByText('Purple · Vertical · Top-out · 0 attempts')).toBeOnTheScreen();
  expect(screen.getByText('Log attempt')).toBeOnTheScreen();
  expect(screen.getByText('Give me a hint')).toBeOnTheScreen();
  expect(screen.getByText('Show beta')).toBeOnTheScreen();
  expect(screen.queryByText('My beta')).toBeNull();
  expect(screen.queryByText(/Testing next go/)).toBeNull();
  expect(screen.queryByText(/Move 1/)).toBeNull();
});

it('edits the holds of a saved problem as a new version, keeping earlier attempts', async () => {
  await addAttempt(mockDb, { id: 'a1', projectId: 'p1', versionId: 'v1', outcome: 'fell', difficulty: 'Pumped', lastHoldId: 'hold-016', note: '', now: '2026-12-19T10:30:00.000Z' });
  await open('/project/p1');
  await fireEvent.press(await screen.findByText('Edit holds'));
  expect(await screen.findByText('7 holds selected')).toBeOnTheScreen();
  expect(screen.getByRole('button', { name: 'Top-out finish, on' })).toBeOnTheScreen();

  await fireEvent.press(screen.getByText('photo hold-007'));
  await fireEvent.press(screen.getByText('Top-out finish'));
  await fireEvent.press(screen.getByText('Save changes'));

  expect(await screen.findByText('Purple · Vertical · 1 attempt', {}, slow)).toBeOnTheScreen();
  expect(screen.getByText(/before the holds were edited/)).toBeOnTheScreen();
  const detail = await getProject(mockDb, 'p1');
  expect(detail?.version.id).not.toBe('v1');
  expect(detail?.version.hold_ids).not.toContain('hold-007');
  expect(detail?.version.top_out).toBe(false);
  expect(detail?.attempts[0].version_id).toBe('v1');
});

it('logs a fall, gives a cue, and asks about it on the next attempt', async () => {
  const router = await open('/project/p1');
  await fireEvent.press(await screen.findByText('Log attempt'));
  await fireEvent.press(await screen.findByText('Fell off'));
  expect(router.getPathname()).toBe('/project/p1/attempt');
  await fireEvent.press(screen.getByText('photo hold-016'));
  await fireEvent.press(screen.getByText('Feet cut'));
  await fireEvent.press(screen.getByText('Save and get a cue'));
  expect(await screen.findByText('Another idea', {}, slow)).toBeOnTheScreen();

  const saved = await getProject(mockDb, 'p1');
  expect(saved?.attempts).toHaveLength(1);
  expect(saved?.attempts[0]).toMatchObject({ outcome: 'fell', difficulty: 'Feet cut', last_hold_id: 'hold-016' });
  expect(saved?.cues).toHaveLength(1);
  expect(saved?.cues[0]).toMatchObject({ attempt_id: saved?.attempts[0].id, hold_id: 'hold-016', difficulty: 'Feet cut', feedback: null });

  await fireEvent.press(screen.getByText('Another idea'));
  await waitFor(async () => expect((await getProject(mockDb, 'p1'))?.cues).toHaveLength(2));

  await fireEvent.press(screen.getByText('Done'));
  expect(await screen.findByText(/Testing next go/)).toBeOnTheScreen();
  expect(screen.getByText(/Fell · Feet cut · last good hold/)).toBeOnTheScreen();

  // Next go: the open cue is asked about and the answer is stored.
  await fireEvent.press(screen.getByText('Log attempt'));
  await fireEvent.press(await screen.findByText("Didn't help"));
  await fireEvent.press(screen.getByText('Sent it'));
  await fireEvent.press(screen.getByText('Save attempt'));
  await waitFor(() => expect(router.getPathname()).toBe('/project/p1'));
  const after = await getProject(mockDb, 'p1');
  expect(after?.attempts.map((attempt) => attempt.outcome)).toEqual(['sent', 'fell']);
  expect(after?.cues[0].feedback).toBe('no');
  expect(await screen.findByText(/Cue: .* \(didn't help\)/)).toBeOnTheScreen();
});

it('gives a hint without logging an attempt', async () => {
  await open('/project/p1');
  await fireEvent.press(await screen.findByText('Give me a hint'));
  expect(await screen.findByText('Hint')).toBeOnTheScreen();

  await fireEvent.press(screen.getByText('Show a hint'));
  expect(screen.queryByText('Another idea')).toBeNull();

  await fireEvent.press(screen.getByText("Couldn't reach"));
  await fireEvent.press(screen.getByText('Show a hint'));
  expect(await screen.findByText('Another idea', {}, slow)).toBeOnTheScreen();

  const saved = await getProject(mockDb, 'p1');
  expect(saved?.attempts).toHaveLength(0);
  expect(saved?.cues).toHaveLength(1);
  expect(saved?.cues[0]).toMatchObject({ attempt_id: null, difficulty: "Couldn't reach" });
});

it('steps through suggested beta and keeps it as my beta', async () => {
  await open('/project/p1');
  await fireEvent.press(await screen.findByText('Show beta'));
  expect(await screen.findByText('Start position', {}, slow)).toBeOnTheScreen();

  await fireEvent.press(screen.getByText('First move'));
  expect(screen.getByText(/^Move 1 of \d+$/)).toBeOnTheScreen();
  expect(screen.getByText(/ to hold \d+, /)).toBeOnTheScreen();

  await fireEvent.press(screen.getByText('Keep as my beta'));
  await waitFor(async () => expect(await getBeta(mockDb, 'p1')).not.toBeNull());
  // Keeping it doesn't send the climber back to the start of the sequence.
  expect(await screen.findByText('Kept as your beta')).toBeOnTheScreen();
  await settle();
  expect(screen.getByText(/^Move 1 of \d+$/)).toBeOnTheScreen();
  const beta = await getBeta(mockDb, 'p1');
  expect(beta).toMatchObject({ source: 'suggested', reach: 'average' });
  expect(beta?.states[0]).toMatchObject({ LH: 'hold-026', RH: 'hold-026' });

  await fireEvent.press(screen.getByText('Hide beta'));
  expect(await screen.findByText('My beta')).toBeOnTheScreen();
});

it('explains when there is no suggestion instead of inventing one', async () => {
  // Two holds near the bottom set the scale; the top hold is then far beyond a normal reach.
  await createProject(mockDb, {
    ids: { project: 'p2', snapshot: 's2', version: 'v2' },
    name: 'Big gap',
    colorLabel: 'red',
    photo: { path: 'projects/p2/photo.jpg', name: 'wall.jpg', width: 1200, height: 1500, synthetic: true },
    thumbnailPath: null,
    analysis,
    confirmed: { ...confirmed, hold_ids: ['hold-004', 'hold-026', 'hold-030'], start_hold_ids: ['hold-030'], finish_hold_ids: ['hold-004'] },
    edits: [],
    now: '2026-12-19T10:00:00.000Z',
  });
  await open('/project/p2');
  await fireEvent.press(await screen.findByText('Show beta'));
  expect(await screen.findByText('No suggestion yet', {}, slow)).toBeOnTheScreen();
  expect(screen.getByText(/A hold may be missing/)).toBeOnTheScreen();
  expect(screen.getByRole('button', { name: 'Keep as my beta' })).toBeDisabled();
});

it('records the climber’s own beta move by move', async () => {
  const router = await open('/project/p1');
  await screen.findByText('Purple corner');
  await testRouter.push('/project/p1/record');
  expect(await screen.findByText('Your start position')).toBeOnTheScreen();

  // Start: both hands on hold-026 (from the problem), feet on hold-030.
  await fireEvent.press(screen.getByText('Left foot'));
  await fireEvent.press(screen.getByText('photo hold-030'));
  await fireEvent.press(screen.getByText('Start position done'));

  // Right hand moves up, then the left hand follows.
  await fireEvent.press(screen.getByText('photo hold-021'));
  await fireEvent.press(screen.getByText('Left hand'));
  await fireEvent.press(screen.getByText('photo hold-016'));
  expect(screen.getByText('Move 3')).toBeOnTheScreen();

  await fireEvent.press(screen.getByText('Save my beta'));
  await waitFor(() => expect(router.getPathname()).toBe('/project/p1'));
  const beta = await getBeta(mockDb, 'p1');
  expect(beta?.source).toBe('climber');
  expect(beta?.states).toEqual([
    { LH: 'hold-026', RH: 'hold-026', LF: 'hold-030', RF: null },
    { LH: 'hold-026', RH: 'hold-021', LF: 'hold-030', RF: null },
    { LH: 'hold-016', RH: 'hold-021', LF: 'hold-030', RF: null },
  ]);
  expect(await screen.findByText('My beta')).toBeOnTheScreen();
});

it('filters the projects list by status', async () => {
  await createProject(mockDb, {
    ids: { project: 'p3', snapshot: 's3', version: 'v3' },
    name: 'Old send',
    colorLabel: 'red',
    photo: { path: 'projects/p3/photo.jpg', name: 'wall.jpg', width: 1200, height: 1500, synthetic: true },
    thumbnailPath: null,
    analysis,
    confirmed: { ...confirmed, top_out: false },
    edits: [],
    now: '2026-12-18T10:00:00.000Z',
  });
  await updateProject(mockDb, 'p3', { status: 'sent' }, '2026-12-18T11:00:00.000Z');
  await open('/projects');
  expect(await screen.findByText('Purple corner')).toBeOnTheScreen();
  expect(screen.getByText('Old send')).toBeOnTheScreen();

  await fireEvent.press(screen.getByText('Sent 1'));
  expect(screen.queryByText('Purple corner')).toBeNull();
  expect(screen.getByText('Old send')).toBeOnTheScreen();

  await fireEvent.press(screen.getByText('Trying 1'));
  expect(screen.getByText('Purple corner')).toBeOnTheScreen();
  expect(screen.queryByText('Old send')).toBeNull();
});
