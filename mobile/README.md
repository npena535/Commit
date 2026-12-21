# Commit for iPhone

The MVP from PRD.md:

1. Photograph a wall, find the holds, then pick and correct a problem.
2. Save it, and log attempts and notes.
3. After a fall, get one short cue for the move that stopped you. The next attempt asks whether it helped.
4. Ask for a hint, step through a suggested beta, or record your own.

It runs in Expo Go. Hold detection runs on your PC through the vision server in `vision/`. If the server can't be reached, you can mark the holds by hand.

Hints and beta are worked out on the phone from hold positions alone. They are suggestions to test, not the best way up: a photo can't show hold shape, wall angle or friction (CLAUDE.md: "A photo alone cannot establish optimal beta").

## Run it on your iPhone

You need Node 20 or later, the Python setup that `./demo.sh` creates, and **Expo Go** from the App Store. Expo Go must support SDK 58; the current App Store version does. The phone and the PC must be on the same Wi‑Fi.

**Terminal 1** (Git Bash, project root): start the vision server on your network.

```bash
./demo.sh --lan
```

It prints `On iPhone: http://192.168.x.x:8765`. The first time, Windows Firewall asks about Python: allow **private networks** only. Your Wi‑Fi must also be set to *Private* in Windows network settings.

**Terminal 2**: start the app.

```bash
cd mobile
npm install        # first time, and after pulling changes
npx expo start
```

Scan the QR code with the iPhone Camera app. It opens in Expo Go.

The app finds the vision server automatically: it uses the address of the PC running Expo, on port 8765. To check, tap the gear icon on the Scan screen, then **Test connection**. Enter the address yourself if:

- `./demo.sh` printed a different port, because 8765 was already taken;
- you started Expo with `--tunnel`; or
- the server runs on another computer.

### Without the server

- **Mark holds myself** is available after framing a photo, and whenever analysis fails or stalls.
- In development builds, the Scan screen has **Try the sample wall**. This bundled synthetic wall comes with an analysis recorded earlier by the PC prototype. It is labelled *Sample · synthetic wall* everywhere and is never presented as live detection.

## The flow

1. **Scan**: take a photo, or choose one from Photos. Drag the frame corners around the problem, from start to finish, then tap **Find holds**. The first time you send a photo to an address, the app asks first. Analysis takes about 5–25 s with Segment Anything. You can cancel it, and after 20 s the app offers **Mark holds myself**.
2. **Pick**: tap a hold or choose a colour chip. Proposals marked dashed may share holds with another line of the same colour.
3. **Check holds**:
   - Tap a hold to add or remove it.
   - Mark the start (S) and the finish (F).
   - Long-press blank wall, or use **Add hold**, to add a hold. With a server, the hold is outlined; without one, a box is added.
   - Undo is always available. **Hold list** is the accessible alternative to the photo.
   - When two lines share a colour, the app asks for the start and finish first, then the server keeps only the holds between them.
   - A tap that lands between several small holds zooms in around your finger instead of guessing. Tap again on the hold you meant.
   - Choose the wall style, and **Top-out finish** if the problem finishes over the top.
4. **Save problem**: the photo is copied into the app and the problem opens on its own screen.
5. **Project**. The route opens on its own; nothing about how to climb it is shown until you ask.
   - **Log attempt**: sent, or fell. If you fell, tap the last hold you controlled, or choose its number, and say what happened (feet cut, swung off, couldn't reach, slipped, pumped). **Save and get a cue** then shows one technique to try, such as a flag, a heel hook or a deadpoint, with one thing to check on the next go. **Another idea** gives the next cue. Your next attempt asks whether the last cue helped, and cues that didn't help aren't offered again.
   - **Give me a hint**: the same cue, without logging an attempt. It never shows the sequence.
   - **Show beta**: a suggested sequence, one move at a time with an arrow, or played through. Set your reach (shorter, average, taller), ask for **Another option**, or **Keep as my beta**. If the start or finish isn't marked, the app says it guessed them.
   - **My beta**: the sequence you kept or recorded. **Record my beta** (in the ⋯ menu) lets you set your start position, then tap each move: choose a hand or foot, then tap its hold. Feet can smear.
   - **Notes**, the Trying/Sent status and **Edit holds**. Editing saves a new version; earlier attempts stay linked to the holds they were climbed on.
   - The ⋯ menu also has Rename, **Export problem (JSON)**, **Share photo** and Delete.
6. **Projects**: every saved problem with its latest note, filtered by All, Trying or Sent.

### Using phone problems to measure the detector

Export a problem from the ⋯ menu, then use **Share photo** on the same problem. Save both files into one folder on your PC, for example with AirDrop or Files and OneDrive. They are named alike, for example `V3-crimps.problem.json` and `V3-crimps.jpg`. Then, from the project root:

```bash
vision/.venv/Scripts/python.exe -m vision.evaluate --photos path/to/folder
```

Each export marks one problem, so evaluate.py reports recall and corrections for it but not precision.

## Checks

```bash
npm run check          # typecheck + lint + unit tests
npx expo-doctor        # dependency and config health
npx expo install --check
```

The live server test runs the app's own HTTP client and analysis validator against a running vision server, using the synthetic sample wall:

```bash
./demo.sh --no-browser            # in another terminal, from the project root
COMMIT_VISION_URL=http://127.0.0.1:8765 npx jest server.live
```

`src/__tests__/screens.test.tsx` renders the real screens with Expo Router's in-memory router and the app's SQL on Node's SQLite. Only the photo view, camera and file storage are stubbed. It covers:

- the sample wall through pick, check, start and finish, top-out and save;
- editing holds as a new version;
- a fall, its cue, and the next attempt's "did it help?";
- a hint;
- suggested beta, keeping it, and the "no suggestion" case;
- recording your own beta;
- the Projects filter.

Last run on 20 Dec 2026, on Windows:

- Jest: 118 passed across 14 suites, including 9 screen flows, 20 beta-planner tests and 12 cue tests. The 3 live tests are skipped without `COMMIT_VISION_URL`.
- Live server tests: last run on 19 Dec 2026, when 3 passed with Segment Anything on the synthetic wall (health, analyse, outline, refine, framed region). The HTTP client has not changed since.
- `tsc` and `expo lint`: clean.
- expo-doctor: 20/20 checks passed. `expo install --check`: up to date.
- `expo export --platform ios` bundled.
- A problem exported by the app's code was paired with its photo and scored by `vision.evaluate --photos` (classical detector, synthetic wall): 7 of 7 marked holds matched.

**Nothing has been run on a real iPhone yet.** See *Not yet verified* below.

PowerShell users: run the same commands. For the live test, set the variable first with `$env:COMMIT_VISION_URL = 'http://127.0.0.1:8765'`, then run `npx jest server.live`.

## How it's built

| Folder | What's in it |
| --- | --- |
| `src/app/` | Screens (Expo Router): `index` (Scan), `pick`, `check`, `hold-list`, `projects`, `settings`, and for each saved problem `project/[id]` with `attempt`, `hint`, `beta` and `record` |
| `src/beta/` | The beta planner (a TypeScript port of the PC prototype's `beta.js`: a search over hand and foot positions, scaled from hold size and spacing), the cue library, and their screens' pieces. Deterministic: no network, no model. |
| `src/export/` | The saved-problem JSON export, with the `reference` block evaluate.py reads. |
| `src/wall/` | Photo and overlay geometry. All positions are fractions of the upright photo. `WallView` pans and zooms the photo and its SVG overlay with one transform on the UI thread, and maps touches back to photo fractions. |
| `src/session/` | The scan in progress: problem selection, start/finish, added holds and undo. This is a pure reducer, kept separate from saved records. |
| `src/vision/` | The replaceable analysis adapter: HTTP to `vision/server.py`, or the bundled sample. Also the server address and the permission to send photos. |
| `src/contract/` | Types generated from `contracts/analysis.schema.json` (`npm run contract:types`), plus a validator that checks every analysis before it is used. |
| `src/db/` | SQLite migrations and queries. Tests run the same SQL against Node's built-in SQLite. |
| `src/photos/` | Orientation is fixed once, when the photo is taken. Photos are stored under the app's documents folder with relative paths, alongside thumbnails. |
| `src/ui/`, `src/theme/` | Controls and the DESIGN.md tokens. Geist is bundled with its licence (`assets/licenses/Geist-OFL.txt`). |

SQLite tables:

| Table | Holds |
| --- | --- |
| `projects` | Name, status, photo, current version |
| `analysis_snapshots` | The analysis exactly as received |
| `problem_versions` | Confirmed holds, start, finish, added holds, wall style and the edit log |
| `attempts` | Each attempt, linked to the version climbed |
| `notes` | Notes on the problem |
| `cues` | Each cue shown (after an attempt or as a hint), where you were stuck, and whether it helped |
| `betas` | Your beta for the problem: the kept suggestion or your recording, one per problem |
| `settings` | Server address, photo-sending permission, and your reach for beta |

Corrections are never overwritten: editing holds adds a version.

## Privacy

- Photos stay on the phone unless you tap **Find holds**. The app asks before the first photo goes to a new address. You can withdraw that permission in Settings.
- Photos travel as plain HTTP to your own PC, so use this only on Wi‑Fi you trust. The server works on the photo in memory and does not save it.
- No account, cloud service or analytics.
- Don't commit gym photos. The app keeps its photos on the phone, never in this folder.

## Not yet verified

These have only been checked by type checking, lint, unit tests and an iOS bundle build. Each one needs a real iPhone:

- Camera capture, photo import (including HEIC) and orientation. Photos are re-encoded upright through expo-image-manipulator, and the app warns if the server reports different dimensions.
- Gestures: pinch, pan, tap, long-press and drag-to-add, plus overlay alignment after zooming, rotating and reopening a saved project.
- LAN reach from the phone to `./demo.sh --lan` through Windows Firewall.
- Sheets, keyboard handling, VoiceOver labels, large text and Reduce Motion.
- The beta arrow animation and playback, the zoom-in on crowded taps, and the share sheet (Save to Files, AirDrop).
- Whether the cues and suggested sequences make sense on real problems. They are tested for consistency, not for climbing quality.

TECH_STACK.md's *First mobile acceptance test* is the checklist to run. Test with a real photo, denied camera access, an unreachable server, two overlapping same-colour climbs and a steep wall. Record which checks ran on the phone.

## Known limitations

- Outlines are SVG inside the zoomed view, so they look slightly soft at high zoom. Skia is the alternative if this matters.
- Standard React Native controls plus iOS action sheets and prompts are used instead of `@expo/ui` SwiftUI controls, to keep Expo Go risk low. Dark mode is not designed yet, so the app stays light.
- When a saved problem is reopened, holds added by hand are boxes, not outlines. The server's outline session belongs to the original analysis.
- Starting **Edit holds** replaces an unsaved scan in progress.
- Dense clusters zoom in rather than showing a magnified inset (DESIGN.md "Check holds").
- Suggested beta uses hold positions only. Distances are estimated from hold size and spacing, so a problem with few holds can look easier or harder than it is. Planning stops after 1.5 s; very busy problems get "too many holds" instead of a sequence.
- Cues are chosen by rules from what happened, the wall style and the direction of the stuck move. They don't learn beyond skipping cues you said didn't help.
- Backups: problems live only in the app's SQLite database on this phone. Export individual problems to keep a copy; there is no import yet.
- The app icon and splash screen are still the Expo template's.
