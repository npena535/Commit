# Commit · iPhone technology stack

**Decision** — Target iPhone only. Author the app in TypeScript with React Native and Expo. Use Apple controls through Expo UI where supported. Develop in VS Code on Windows and test on a physical iPhone. Use this guide alongside PRD.md and DESIGN.md. Keep the existing vision-first assignment in CLAUDE.md.

## Repository and setup

- Keep mobile/ for the Expo project and vision/ for the Python experiment. Share versioned JSON schemas and synthetic fixtures in contracts/. Preserve existing repository files and lockfiles.
- Complete the local vision experiment before starting the mobile milestone. During mobile setup, choose an Expo SDK supported by the installed Expo Go app. Install Expo packages with npx expo install from mobile/. Use npm unless an existing lockfile indicates otherwise. Check compatibility with npx expo install --check and npx expo-doctor.
- Add packages as features require them. Commit dependency manifests and lockfiles. Keep environments, model weights, photos, credentials and generated outputs out of Git.

## Mobile implementation

| Area | Choice | Commit usage |
| --- | --- | --- |
| App | React Native, Expo, strict TypeScript | iPhone screens, typed domain logic and accessible layouts |
| Navigation | Expo Router native stack | Scan → Review → Project, native back gestures and modal sheets |
| System controls | @expo/ui via @expo/ui/swift-ui | Group SwiftUI controls in Host. Use a Picker for wall type, Toggle for preferences and Menu for project actions where available. |
| Apple conventions | expo-symbols, expo-haptics | SF Symbols with spoken labels and light feedback when confirming a hold |
| Capture | expo-camera, expo-image-picker | Still photo or system photo library. Ask only for permissions needed for the selected action. |
| Overlay | react-native-svg, react-native-gesture-handler, react-native-reanimated | Polygons, start and finish markers, arrows, pinch and pan |
| Brand | expo-font, Geist, React Native StyleSheet | Bundle the font and licence. Put the DESIGN.md colour, type and corner tokens in one shared tokens file. |
| Local persistence | expo-sqlite, expo-file-system | Store project metadata, holds, edits and attempts in SQLite. Copy photos into persistent app documents and store relative paths. |
| State | React hooks and useReducer | Keep temporary selection and undo history separate from persisted records. |
| Tests | jest-expo, React Native Testing Library, pytest | Verify coordinate transforms, selection, persistence and Python output. |

Prefer native system text and behaviour inside Apple controls. Use Geist for app-owned content. Keep controls legible in light and dark mode, with Dynamic Type and VoiceOver. Use system materials where available and avoid imitation glass. Check each component against the installed SDK and iOS version. Fall back to standard React Native controls if needed. Do not introduce a third-party design system.

### Photo editor

Render the photo and paths in one coordinate system. Normalize orientation once. Store positions as fractions of the upright original. With aspect-fit, compute scale as min(viewWidth/imageWidth, viewHeight/imageHeight). Center the scaled image, then apply the same pan and zoom to the photo and overlay. Invert these transforms for touch input. Ignore taps in the margins. Test a saved project after reopening at a different viewport size.

Use outlines with contrasting black and white strokes, dashed uncertain holds and labels. Pink belongs to actions and current step markers. Never rely on a route colour alone for selection. Provide an accessible list alternative. Never show beta until requested.

## Detecting routes

1. Start in a Python virtual environment with NumPy, OpenCV, Pillow and pytest. Benchmark an existing climbing hold detector or segmenter. Use ONNX Runtime CPU only with compatible, verified weights and matching preprocessing. Record model provenance, licence and limitations. Preserve a fixture path when real inference is unavailable.
2. Estimate colour within each mask, flag low-confidence samples and propose memberships using colour and proximity. Keep original detections separate from user edits. A detector alone cannot determine which same-colour holds form a problem.
3. Start with CLI output. Once the experiment works, wrap the same analysis function in FastAPI with Pydantic and Uvicorn for local development. Expose POST /analyse. Validate the response on the phone. Include schema version, upright dimensions, model ID, stable hold IDs, normalized boxes or polygons, colour candidates, scores, problem memberships and ambiguous IDs.
4. Use a replaceable TypeScript analysis interface with fixture, HTTP and later on-device implementations. Label fixtures clearly. For local testing, configure the computer's reachable LAN address on a trusted network. The iPhone's localhost points to the phone. Use synthetic data for unencrypted tests. Obtain consent before transmitting photos and use HTTPS for private images. Keep manual editing usable offline. No hosted backend or login required for the prototype.
5. Test on real gym photos before promising accuracy. Record corrections and time to confirm. Retain an assisted wall-type picker for overhangs. A single image cannot establish hidden surfaces or metric reach.

## When to introduce native Swift

Move from Expo Go to an Expo development build with expo-dev-client and EAS Build when custom Swift is required. For a physical iPhone using EAS on Windows, plan for Apple Developer Program membership and device registration. Keep custom Swift in a local Expo module under mobile/modules/. Rebuild when native dependencies or Swift code change.

- **Offline detection** — Evaluate Core ML and Vision after proving model quality and conversion compatibility. Compare predictions on identical fixtures, latency, memory and battery use. Keep colour grouping and user correction available.
- **Spatial capture** — Use ARKit for tracking and supported scene depth or mesh reconstruction. Check device capabilities at runtime. Use RealityKit only if an interactive 3D preview helps the climber. Keep photo mode available on every supported device.
- **Coaching** — Validate proposed steps against confirmed holds and contacts before generating explanations. Start with reviewed cues and optional hints. Defer video pose analysis, generative services and cloud sync until independently justified.

## First mobile acceptance test

Capture or import a photo, select and correct a proposed problem, save it, relaunch offline and reopen it with accurately aligned holds. Repeat with denied camera access, unreachable analysis, two overlapping same-colour climbs and a steep wall. Record which checks ran on a real iPhone.

## Reference documentation

[Expo SwiftUI](https://docs.expo.dev/versions/latest/sdk/ui/swift-ui/) · [Apple HIG](https://developer.apple.com/design/human-interface-guidelines/) · [Expo Camera](https://docs.expo.dev/versions/latest/sdk/camera/) · [SVG](https://docs.expo.dev/versions/latest/sdk/svg/) · [Local Expo modules](https://docs.expo.dev/more/create-expo-module/) · [iOS device builds](https://docs.expo.dev/tutorial/eas/ios-development-build-for-devices/) · [Vision and Core ML](https://developer.apple.com/documentation/vision/recognizing-objects-in-live-capture) · [ARKit reconstruction](https://developer.apple.com/documentation/arkit/visualizing-and-interacting-with-a-reconstructed-scene)
