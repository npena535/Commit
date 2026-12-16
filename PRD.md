# Commit
## Product requirements · Indoor bouldering · Draft 01

**Promise**  
Photograph a wall, pick a problem and learn something useful for the next attempt. Let climbers decide how much of the puzzle to reveal.

### The first session

1. Open directly to the camera. Offer photo import with equal functionality. Ask for camera access only when needed. No account, measurements or grade required.
2. Frame an empty wall from start to finish. Show the original photo immediately. If analysis sends a photo off the device, explain where it goes and ask first. Allow manual marking offline.
3. Automatically propose all visible colour-coded problems. Tap any hold to isolate one. If two purple lines cross, ask for the start and finish before guessing which holds belong. Preserve uncertain candidates for review.
4. Confirm the starting hands, any marked feet and the finish. Allow matching on one hold, separate starts, shared volumes and a top-out. Tap to toggle a hold, long-press blank wall to add one, pinch to zoom. Offer undo and a visible Add hold action.
5. Select Slab, Vertical, Overhang, Roof, Mixed or Unsure. For mixed terrain, mark angle changes on the photo. Keep unfamiliar geometry visible as a limitation.
6. Save the problem locally. Default to an unspoiled photo. Offer **Give me a hint** and **Show beta** separately. Never reveal the finish sequence merely because someone opened a project.
7. After an attempt, tap the last controlled hold and select a difficulty such as “Feet cut”, “Swung off” or “Couldn't reach”. Return one cue to test. Let the climber record what worked, save their own beta or mark the problem sent.

### What counts as useful beta

Rank plausible options for this climber. Prefer controlled moves with workable feet, fewer hard reaches and fewer unnecessary adjustments. Allow an alternative for a shorter reach or a preference for dynamic movement. Height and wingspan are optional. Without a scale reference, use relative distances and avoid exact reach claims.

A step must refer to confirmed hold IDs, name the moving limb, identify the target and explain one purpose. Track both hands and feet across steps. Distinguish a free flag or wall smear from a hold contact. If a move needs a particular surface or pull direction, ask a specific question or offer a conditional cue. Never infer usable edges from colour alone.

| Situation | Example cue to test |
| --- | --- |
| Rightward reach off a high right foot, body swinging out | Try a left flag. Extend your left leg out left before you release your right hand. See whether your hips stay quieter. |
| High feature with a usable lip | If the lip catches your heel, try a heel hook and pull your hips toward it before reaching. |
| Feet swing away under a roof | If there’s an opposing edge, try a toe hook with the top of your shoe to resist the swing. |
| Edge that works with outward pressure | Try a gaston with your thumb down and elbow out. Check whether your feet let you press outward against the edge. |

Examples are editorial guidance. Show only the cue supported by the selected move. If the wall hides a critical contact, request another view or stop the sequence there. A climber can always edit or dismiss a suggestion.

### Build order

**First experiment — validate detection before building a coaching model.** Run the existing [hold and route segmentation notebook](https://github.com/xiaoxiae/Indoor-Climbing-Hold-and-Route-Segmentation) on a small set of consented gym photos. Compare against a [pretrained hold detector](https://huggingface.co/samolego/yolo-holds) plus OpenCV colour grouping. Check licences before distribution. Do not treat bounding boxes as exact outlines. Reserve photos from a second gym for evaluation.

**Milestone 1 — a usable project log.** Assume the existing Windows and iPhone workflow. Use Expo Go, React Native, TypeScript, Expo Router, expo-camera, expo-image-picker, react-native-svg, local photo files and expo-sqlite. Keep vision behind a replaceable Python API. Implement capture, automatic candidates, correction, local projects, attempts and manual notes. Support manual use if analysis fails. Clearly label sample data in development. Do not represent scripted examples as live analysis.

**Milestone 2 — hints and suggested beta.** Begin with climber-reviewed cues triggered by attempt feedback. Generate candidate contact sequences with a constrained search over the confirmed holds. Score plausible transitions and reject missing targets. Validate on actual ascents with climbers of different reaches. A language model may explain a validated move in plain language. Keep hold selection and the final contact checks deterministic.

**Milestone 3 — geometry and movement.** Initially use a side photo as a reference for the climber. Later evaluate calibrated multi-view capture or [ARKit scene depth](https://developer.apple.com/documentation/arkit/arframe/scenedepth) on supported LiDAR devices with a native build. For recorded attempts, compare predicted contacts with climber corrections. Treat occluded limbs as unknown.

### Implementation contract

- Store points and outlines as fractions of the upright original image dimensions. Preserve the original when zooming, cropping the viewport or rotating the phone.
- POST /analyse accepts one image. Return image dimensions, model version, holds with stable IDs, boxes or polygons, colour candidates and detection scores, plus proposed problems with member IDs and ambiguous IDs. Keep confidence in detection separate from confidence in grouping.
- Store confirmed membership, start assignments, finish, wall style and user edits separately. Reanalysis must never silently discard corrections. Link attempts to a saved problem version.
- Process images transiently on the server. Disable image logging and training reuse. Delete local copies with the project after confirmation. No background uploads.
- Handle declined permission, timeouts, no holds, duplicate colours, chalk-covered feet, tape-only sets, shared volumes and obscured roofs. Always preserve the photo and manual editing path.

### Proposed validation gates

Use 30 photos across two gyms, including overlapping colours, small footholds and steep terrain. Ask setters or experienced climbers to mark reference problems. Record hold precision and recall, problem membership errors, corrections and time to confirm by wall style. Compare with manually marking the same problems in counterbalanced order.

Proceed with automatic selection if it beats manual marking in median time and at least 80% of clear single-colour problems need at most two corrections. Report ambiguous walls separately. These are proposed targets, not measured results.

Before public beta suggestions, verify zero references to absent holds in the test set. Have climbers try alternatives and rate whether the hint helped them understand or improve the move. A different successful sequence is valid. Track spoilers and misleading cues alongside sends.

### Research boundary

[Move sequence research](https://arxiv.org/abs/2503.00458) reports inconclusive results even with structured hold inputs. A single image also lacks reliable depth, friction and hidden grip geometry. Commit should present hypotheses the climber can test and record.
