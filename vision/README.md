# Commit vision prototype

This is a local prototype that runs on your PC. It finds climbing holds in a wall photo, groups them by colour and position into proposed problems, lets you confirm one problem in a phone-sized UI, and can suggest a move-by-move beta for it. That UI follows DESIGN.md. It runs entirely on your PC: there is no cloud account, paid API or photo upload, and it never loads a pickle or runs a remote script. One optional, one-time model download (`./demo.sh get-model`) gives much better hold outlines. Your original photo is never modified.

It has three parts:

| Part | What it is for |
| --- | --- |
| **PC prototype** (`./demo.sh`) | The app's core flow in a 390×844 phone frame: scan and frame → pick a problem → check holds → save → show beta. Beside the frame is a developer inspector. |
| **CLI** (`python -m vision.cli`) | Batch analysis. Writes JSON, an annotated overview, a detections debug image and one preview per proposed problem. |
| **Evaluation** (`python -m vision.evaluate`) | Scores an analysis against your own labelled holds: precision, recall, and corrections per problem (the PRD's ≤2-corrections gate). |

## Start the demo

**Git Bash** (from the project folder):

```bash
./demo.sh
```

The script does four things:
1. Creates `vision/.venv` if it doesn't exist.
2. Installs `vision/requirements.txt` the first time, and again whenever that file changes.
3. Starts the server on port 8765, or on the next free port if 8765 is taken.
4. Opens the browser at the right address.

Press Ctrl+C to stop it. Options are passed through, for example `./demo.sh --lan`, `./demo.sh --port 8800` or `./demo.sh --no-browser`.

**Better hold detection (recommended, once):**

```bash
./demo.sh get-model
```

This downloads two models from pinned revisions on Hugging Face and checks every file against its SHA-256:
- Segment Anything 2.1 tiny (156 MB, Apache-2.0), which outlines holds;
- D-FINE nano (15 MB, Apache-2.0), a small people detector, so climbers in the photo are not outlined as holds.

They go into `vision/models/`, which Git ignores. No account is needed. Restart `./demo.sh`: the terminal says `Detector: Segment Anything outlines`, and the app uses it by default. Analysing a photo then takes 5–25 seconds instead of under one; see [Detectors](#detectors). `./demo.sh get-model --check` re-verifies the files. If you downloaded Segment Anything before 2026-12-16, run `./demo.sh get-model` again to add the people detector; the files you already have are only re-checked.

The project folder is inside OneDrive, so OneDrive also syncs the model (and `vision/.venv`). That is harmless, but if you want to save space, right-click `vision/models` and choose **Free up space**.

**VS Code:** press F5 and pick **Commit: PC prototype**, configured in [.vscode/launch.json](../.vscode/launch.json). The Run button on `vision/server.py` also works.

**PowerShell:** `.\vision\.venv\Scripts\python.exe -m vision.server`

Two things to know:
- **Bash and PowerShell need different paths.** In Git Bash, write `vision/.venv/Scripts/python.exe` with forward slashes; backslashes are escape characters in bash. Activating the venv works too: `source vision/.venv/Scripts/activate`, then `python -m vision.server`.
- **If you see "The prototype didn't start",** the page was opened as a file, from another server, or from an old demo that is still running. Run `./demo.sh` and use the address it opens. Stop the old demo with Ctrl+C in its terminal.

Run the tests with `vision/.venv/Scripts/python.exe -m pytest vision/tests`, or from VS Code's Testing panel.

## Using the PC prototype

1. **Scan and frame.** Choose **Choose a wall photo** (JPEG or PNG) or **Try a sample wall** (a synthetic wall, not a real photo).
   - For your own photo, drag the corners around the problem, from start to finish, then choose **Find holds in this area**.
   - Only that area is analysed, at full detail. A whole-wall shot shrinks every hold, and the floor, mats and ceiling add false ones, so framing is the single biggest accuracy fix.
   - **Use whole photo** skips framing. **Back** from the next screen returns here to adjust the frame.
   - The photo is analysed in memory by the local server.
2. **Pick.** The view opens on the framed area and zooms to a problem when you choose it. After a whole-photo scan of a busy wall (120 holds or more), a note suggests going back to frame just your problem, which catches more small holds. Proposed problems appear as chips ("Purple · left", "Red · right"); positions are relative to your frame. Uncertain proposals have flags such as `same_color_nearby` or `possibly_merged`. Their chips have a dashed outline, and choosing one shows a note: the app asks for the start and finish holds before trusting the grouping.
3. **Check holds.** Choose what a tap does:
   - **Holds:** a tap removes or restores a hold.
   - **Start / Finish:** a tap marks that hold.
   - **+ Add hold**, or a long-press, adds a missed hold. With the Segment Anything detector, a tap on the missed hold outlines it in about a tenth of a second, and dragging a box outlines the largest shape inside it. If nothing hold-like is under the tap, or the photo is no longer in the server's memory, a plain box is added instead and a message says so.

   **Undo** (or Ctrl+Z) reverses the last change. Use the mouse wheel or a pinch to zoom, drag to pan, and double-click to reset the view. For an uncertain problem, choosing a start and a finish calls `/api/refine`, which keeps only the holds along the path between them. Wall style and the hold list are in the sheet at the bottom.
4. **Save.** The project stores the analysis snapshot, your confirmed holds, start/finish, wall style and an edit log. It is kept in the browser (IndexedDB) on this PC. **Export JSON** downloads it; the format is in [contracts/README.md](../contracts/README.md).
5. **Show beta** (on a saved problem) suggests the climb one move at a time. See "Suggested beta" below.
6. **Mark holds myself** skips detection when it fails badly.

The **developer inspector** next to the phone frame is not part of the app. It lets you:
- switch detector and sensitivity, or import a recorded-detections JSON file
- see timings and warnings
- show hold IDs or every detection
- inspect the JSON of any hold or problem
- **Label every hold** on the current photo and download the labels (see [Evaluate against your own labels](#evaluate-against-your-own-labels))
- download the analysis, the annotated PNG, or a **Reference for evaluate.py** built from the holds you confirmed

### Opening it on your iPhone (before Expo)

`./demo.sh --lan` listens on your network and prints an address such as `http://192.168.x.x:8765`. Open that address in Safari on the iPhone while it is on the same Wi‑Fi. **Type the `http://` part.** Windows Firewall will ask the first time; allow **private networks** only.

If Safari tries `https://`, the old server only logged `WARNING: Invalid HTTP request received.` Now it explains that the browser tried a secure connection and prints the `http://` address to use. It says this at most once a minute. If the page loaded anyway, Safari fell back to `http://` by itself and nothing is wrong.

On the phone, the developer inspector is hidden, and the layout uses the visible screen height, so Safari's toolbar no longer covers the bottom buttons.

This is plain HTTP, so use it only on a network you trust and only with synthetic or consented photos. You confirmed on 2026-12-15 that the flow works on your iPhone this way. It will not show what Expo Go feels like, but you can check tap sizes and the flow on the actual screen. iPhone photos chosen through Safari normally arrive as JPEG. If a HEIC file reaches the server, it returns a message asking for JPEG.

## CLI

Git Bash, from the project folder (in PowerShell, write `.\vision\.venv\Scripts\python.exe` and backslash paths):

```bash
py=vision/.venv/Scripts/python.exe

# your photo (or a folder of photos), built-in detector
$py -m vision.cli --image vision/photos/wall.jpg --output-dir vision/output/wall

# more or fewer detections: low | medium (default) | high
$py -m vision.cli --image vision/photos/wall.jpg --output-dir vision/output/wall --sensitivity high

# recorded detections instead of detection
$py -m vision.fixtures.make_sample vision/output/sample_wall.png
$py -m vision.cli --image vision/output/sample_wall.png \
  --detections vision/fixtures/sample_detections.json --output-dir vision/output/sample

# only part of the photo: x,y,width,height as fractions (what the frame does in the UI)
$py -m vision.cli --image vision/photos/wall.jpg --output-dir vision/output/wall --region 0.3,0.1,0.4,0.85

# Segment Anything outlines (after ./demo.sh get-model): slower, much better outlines
$py -m vision.cli --image vision/photos/wall.jpg --output-dir vision/output/wall --detector sam

# a verified ONNX model (see "Adding a trained model")
$py -m vision.cli --image vision/photos/wall.jpg --output-dir vision/output/wall \
  --detector onnx --model vision/models/holds.onnx
```

For each photo, the output folder gets these files:

| File | Contents |
| --- | --- |
| `<stem>.analysis.json` | The contract document described below. |
| `<stem>.annotated.png` | Every proposal, outlined in its own colour and numbered. |
| `<stem>.detections.png` | Every detection with its ID and score, for debugging the detector. |
| `<stem>.problem-NNN.png` | One proposal highlighted and the rest dimmed. Ambiguous holds are dashed. Review one problem at a time here. |

`vision/photos/`, `vision/output/` and `vision/models/` are ignored by Git. Keep gym photos and weights there. Never commit identifiable gym photos.

## Detectors

| Detector | When to use it | Notes |
| --- | --- | --- |
| `sam` (default once downloaded) | For real photos. Run `./demo.sh get-model` once. | Proposes points cheaply, then lets Segment Anything 2.1 tiny outline each hold, in [detectors/sam_holds.py](detectors/sam_holds.py). Finds white, grey and black holds and volumes that the colour detector misses, with accurate outlines. With the people detector (downloaded with it), climbers are left out. It takes about 2 s plus 45 ms per proposal on a 12-thread laptop CPU: 5–25 s per photo, less for a smaller frame. Details below. |
| `classical` | When the model isn't downloaded, or for speed (0.1–0.4 s). Needs no weights. | Uses OpenCV colour contrast against an estimated wall background, in [detectors/classical.py](detectors/classical.py). Its scores are heuristic, not probabilities (`model.score_semantics: "heuristic"`). |
| `onnx` | When you have a trained model you are allowed to use. | Runs ONNX Runtime on the CPU, in [detectors/onnx_yolo.py](detectors/onnx_yolo.py). It reads YOLO-style raw outputs (with NMS applied here) or end-to-end outputs. It accepts only `.onnx` files with a SHA-256-pinned manifest. |
| recorded JSON | To compare detectors, or to replay detections from another tool. | Uses strict validation, in [detectors/recorded.py](detectors/recorded.py). |

All of them return the same `Detection` records ([detectors/base.py](detectors/base.py)). Colour sampling, grouping, rendering and the contract do not change when you swap detectors.

### Model evaluation (checked 2026-12-15)

| Candidate | Source and format | Licence | Decision |
| --- | --- | --- | --- |
| [samolego/yolo-holds](https://huggingface.co/samolego/yolo-holds) | Hugging Face. Ships only `model.pt` (a PyTorch pickle), plus `detect.py` and `inspect.py`. The model card says it is fine-tuned from Ultralytics YOLO26n on two Roboflow hold datasets. It has no ONNX export and no published accuracy figures. | **AGPL-3.0**, inherited from Ultralytics. Using it in a closed app needs an Ultralytics commercial licence. | Not used. A `.pt` file is a pickle, and CLAUDE.md forbids loading one. The licence is incompatible with a closed commercial app. |
| [ricardosreichert/holds_yolo_v8](https://huggingface.co/ricardosreichert/holds_yolo_v8) | Hugging Face, `.pt` only. | No licence stated. | Not used. |
| [xiaoxiae/Indoor-Climbing-Hold-and-Route-Segmentation](https://github.com/xiaoxiae/Indoor-Climbing-Hold-and-Route-Segmentation) | Research code and notebooks; the dataset is on Kaggle. Last pushed 2023-03. | Code **GPL-3.0**; dataset **CC BY-SA 4.0**. | Not used for inference. The dataset could serve for benchmarking, but share-alike terms apply to anything derived from it. |
| Built-in `classical` detector | This repository. | Project code; OpenCV (Apache-2.0) and NumPy (BSD). | **Kept as the fallback.** It is reproducible and needs no weights, but it has real accuracy limits (see Results). |
| [onnx-community/dfine-nano-coco-ONNX](https://huggingface.co/onnx-community/dfine-nano-coco-ONNX) @ `89df95b0` | Hugging Face. One ONNX fp32 file (15 MB), exported in 2026-09 from [ustc-community/dfine-nano-coco](https://huggingface.co/ustc-community/dfine-nano-coco), D-FINE nano trained on COCO's 80 classes. Only "person" is used. | **Apache-2.0** (model card and upstream). COCO images carry their own Flickr licences; check before shipping, as for any COCO-trained model. | **Selected as the people filter** (2026-12-16). Same pinning as below. The older `onnx-community/dfine_n_coco-ONNX` (2025-04) predates upstream's 2025-08 "Fix weights" commit; it scored visible climbers only 0.3–0.5, against 0.65–0.93 for this export, so it was not used. |
| [onnx-community/sam2.1-hiera-tiny-ONNX](https://huggingface.co/onnx-community/sam2.1-hiera-tiny-ONNX) @ `b9034919` | Hugging Face. ONNX fp32: a vision encoder (134 MB of weights) and a prompt encoder/mask decoder (21 MB). It is converted from [facebook/sam2.1-hiera-tiny](https://huggingface.co/facebook/sam2.1-hiera-tiny), Meta's Segment Anything 2.1. It is a general segmenter and was not trained on climbing holds. | **Apache-2.0** (model card; Meta's SAM 2 checkpoints are Apache-2.0). | **Selected as the recommended detector** (2026-12-15). These are ONNX files, not pickles; the download is pinned to a commit and to per-file SHA-256s ([fetch_model.py](fetch_model.py)), and nothing downloaded is executed as code. |

No permissive, climbing-specific ONNX hold detector was available, so the recommended detector pairs a general segmenter with climbing-specific rules. The `onnx` adapter is ready for a trained hold detector. The practical route to a production model is to train a commercially usable architecture on photos you label yourself. Candidates are RF-DETR, D-FINE, RT-DETR (lyuwenyu) or YOLOX; their main repositories are Apache-2.0, but check the licence of each specific checkpoint. Then export to ONNX for this prototype and to Core ML for the app. Training with Ultralytics (YOLOv8/11/26) makes the weights AGPL unless you buy their licence. Licence labels are not legal advice; review them before release.

### How the Segment Anything detector decides what is a hold

SAM outlines whatever object is under a point; it has no idea what a hold is. [detectors/sam_holds.py](detectors/sam_holds.py) adds the climbing knowledge:

1. **Wall.** SAM is asked for the surface under five points near the frame centre. If a large part of the photo is left over, it is asked again on that part's dominant colour (not on a hold), up to three times. A section is added when it carries coloured holds about as densely as the first one, so a second wall at another angle counts, while mats and ceiling don't. The wall only orders the work and supplies wall colours. If the wall fills the frame, it does nothing.
2. **Proposals, in this order:**
   1. One point inside every hold the colour detector finds at its most sensitive. These are tried first, on or off the wall, because a climber touching a hold can cut it out of the wall mask.
   2. Large-scale blob points, which are the only proposals in the middle of a big volume.
   3. Small blob points on the wall, ranked by edge sharpness. Holds have crisp edges; painted texture and shadows don't.
   4. Once a wall has been found, small blob points off it are dropped. Off the wall they land on chalk on the mats, ceiling lights and people.
3. **Segmenting.** It segments proposals in parallel: 320 at most (`low` 200, `high` 480), within a 25 s time budget. A busy wall earns more: while at least 40% of the last 50 runs still found a new hold, it carries on up to twice the limit (a whole gym wall can carry 300 holds). Points inside, or right beside, a hold already found are skipped for free, and so are points on a volume already found that are the volume's own colour (its texture). A differently coloured point on a volume (a white foot chip on a navy panel) is still tried. It stops early once 80 proposals in a row have produced no new hold. When SAM finds a clean shape but is unsure of it (often on big volumes), it asks again with that shape's bounding box.
4. **Keeping.** A mask is kept when it is hold-sized or volume-sized, compact, confident (predicted IoU at least 0.70, stable) and different from the wall right around it. It is rejected when it is any of these:
   - **Background.** A big region mostly surrounded by something other than the wall found, or a big region running off the frame where no wall is around it.
   - **Wall.** A big or frame-cut region lying on SAM's own wall surface (a whole section, or a panel).
   - **Tape, tag string or seam.** Long and thin.
   - **Shadow.** A colourless, slightly darker region with a soft edge, on a colourless wall. On a coloured wall a shadow keeps the wall's colour, so a grey patch there is a hold: out of focus, a blue hold on a yellow wall blurs to grey.
   - **Grade card or sign.** It needs a four-cornered outline *and* print: white paper in a black frame, or bright paper inside a dark frame, or text texture. A box volume also has four corners but no print, and stays. Anything built around a card (its frame) or sitting on it (its coloured grade icon) is dropped too. Shapes are only judged on masks big enough to have one: SAM's masks are 256 pixels across, and in a wide shot small round holds look square.
   - **Chalk.** A small, blotchy, white patch on a dark wall only. On a mid-grey wall, the same numbers describe light grey holds.
   - **Wall seen between dark holds, or a lighting patch.**
5. **Climbers.** When the people detector is downloaded, every person it finds with a score of at least 0.6 is outlined by Segment Anything, using their box as the prompt. Proposals on a climber are skipped, except colour-detector points (a small hold in a hand sits at the edge of the outline). A mask at least half on a climber (a shoe, a sleeve, a cap) is dropped. The analysis then warns that people were found and that holds behind them can't be found. This adds 0.1–0.3 s.
6. **Tidying.** Duplicates are merged; a hold on a volume keeps both outlines. Large, low-colour masks carrying other holds are flagged as volumes. Bolt holes are dropped: specks far smaller than the typical hold, or a tight group of tiny, round, colourless, dark masks of one size.

The thresholds come from eight public indoor photos and two outdoor walls (see Results), not from a labelled set. Treat them as a starting point.

**Repeat runs and tap-to-outline.** The image encoding (the slow 2 s step) of the last 4 photos is kept in memory, never on disk, keyed by a hash of the pixels. Analysing the same framed photo again at another sensitivity skips it, and `/api/outline` answers a tap by running only SAM's small decoder (60–110 ms on this PC). A tap outlines the smallest confident shape under it, up to hold size; a box outlines the best shape inside the box, up to volume size. Restarting the server forgets them.

Scores combine SAM's predicted IoU, mask stability and contrast. They are heuristic (`score_semantics: "heuristic"`), not probabilities. For debugging, set `detector.trace = []` to record what happened to every proposal, and read `detector.last_run` for counts.

**Colour cast.** For every detector, the analyzer samples the wall in a thin ring around the holds. It takes the most common roughly grey colour there. If that grey wall covers at least a quarter of the ring and has a tint (shade, warm lights), the image is white-balanced before colours are named, and a warning says so. With several walls in one photo (yellow, grey and blue panels), only the grey one measures the cast. Their overall median would be a made-up "grey", and correcting towards it tints every hold. Plywood and painted walls are left alone; a cool tint may be stronger than a warm one, because deep shade is bluer than plywood is orange.

**Hold colour.** Colours are sampled from the hold's outline, leaving out the outer fifth of its radius. Outlines run a little wide, and the rim of a white hold on a blue wall is blue. Light and dark names (white or grey, yellow or brown) go by the hold's lit side, its brighter quarter, because a hold half in its own shadow is still called by its colour. Black is decided by the typical pixel, so a black hold's highlights don't make it grey. Dark olive (hue past orange) counts as yellow in shade, not brown.

### Adding a trained model

Put `holds.onnx` and `holds.onnx.json` under `vision/models/`:

```json
{
  "model_id": "holds-detector",
  "model_version": "2027-01",
  "sha256": "<sha256 of holds.onnx>",
  "license": "Apache-2.0",
  "source": "where it came from",
  "output_format": "yolo-raw",
  "class_names": ["hold", "volume"],
  "volume_class_ids": [1],
  "score_threshold": 0.25,
  "iou_threshold": 0.5
}
```

Running with `--detector onnx` and no manifest prints the file's SHA-256 for you. A wrong hash or a missing field stops the run. To use the model in the PC prototype, start it with `./demo.sh --model vision/models/holds.onnx`, or set `COMMIT_ONNX_MODEL`. Segmentation-mask outputs are not decoded yet: boxes only.

## How colour and grouping work

- **Upright first.** EXIF orientation is applied once. Every coordinate in the output is a fraction (0–1) of the upright original image.
- **Colour.**
  - It is sampled from the detection's mask polygon when there is one. Otherwise it uses the box interior, inset 18%, and sets `background_contamination_likely` when the box looks mixed.
  - Chalk (bright, unsaturated) and deep shadow are excluded from the hue estimate, and `chalk_likely` is set.
  - Hue uses circular statistics, so red at 178° and red at 2° are neighbours.
  - Low-saturation holds become `white`, `grey` or `black` with `neutral: true` instead of getting a random hue.
- **Grouping** ([grouping.py](grouping.py)):
  1. Holds are clustered by colour similarity on the hue circle. A cluster whose hue range grows too wide is split.
  2. Each colour cluster is split spatially: build a minimum spanning tree and cut edges much longer than the typical gap (between 7% and 25% of the photo diagonal).
  3. **One colour can therefore become several problems.** The app never assumes every red hold is one route.
- **Flags instead of false confidence:** `same_color_nearby`, `overlaps_other_problem`, `possibly_merged`, `single_hold`, `neutral_color`, `shared_volume`. The first three set `needs_start_finish`. A volume is attached to a problem only when two or more of that problem's holds are close to it, and a volume near several problems is listed in each problem's `shared_hold_ids`.
- **Refinement.** Once the climber gives a start and a finish, `refine_with_endpoints` keeps the spanning-tree path between them plus holds within a corridor around it.

## Suggested beta

**Show beta** on a saved problem opens one move at a time, as DESIGN.md describes:
- The heading says "Move 3 of 7".
- The text names the limb, the direction and one purpose ("Right hand up and right. Gains height while your left hand holds you on."), plus at most one cue to test.
- On the photo, markers show where both hands (LH, RH) and both feet (LF, RF) are.
- The moving limb is pink, slides along a white arrow, and gets a pink numbered badge placed beside the hold, not on it.
- **Back** and **Next** step through the moves. The play button animates them; Reduce Motion turns the sliding off.
- **Another option** finds a different sequence, and **Hide beta** returns to the unspoiled project.
- The arrow keys and the space bar also work.

It is never shown until asked for.

**How it works** ([web/js/beta.js](web/js/beta.js)). It runs in the browser, so it will run on the phone too.
- **The search.** A deterministic A* search over the confirmed holds only. Each step moves one hand or one foot.
  - Hard limits for an average climber, about 1.7 m tall: how far apart the hands can be, how far the hands can be above the feet, and how far the feet can spread. Feet also stay below the lower hand.
  - Costs make it prefer normal-length moves over lunges, feet under the hands, few crossovers and few mid-problem matches.
  - It ends with both hands on the finish: matched on one finish hold, or one hand on each of two.
- **Missing start or finish.** If none is marked, it guesses: the finish is the highest hold, and the start is the lowest hold that leaves room for feet below it. It says it guessed.
- **Scale.** A photo has no scale, so metres are estimated from typical hold size (~13 cm) and spacing (~45 cm). Every distance is relative, and the text never claims exact reaches.
- **Limits.**
  - It refuses proposals with more than 40 holds (usually several problems merged together) and gives up after 1.5 s instead of freezing the phone.
  - If no chain of holds is within reach, it says a hold may be missing rather than inventing a move.

**What it can't know.**
- It knows only where the holds are, not their shape (jug, crimp, sloper or pinch), so it never names grip types.
- It doesn't know the wall angle or friction, beyond the wall style you chose, which only changes the start cue.
- It doesn't know your height. The planner already supports shorter and taller reach, but the UI doesn't offer it yet.

Treat every plan as a hypothesis to try on the wall (PRD "Research boundary").

## Contract

`schema_version` is `1.2`. Version 1.2 added `region`: the framed area that was analysed, or `null` for the whole photo. The JSON Schema is [contracts/analysis.schema.json](../contracts/analysis.schema.json), generated from [contract.py](contract.py); a test fails if the two drift apart. Rules for the app, the saved-problem format and the SQLite mapping are in [contracts/README.md](../contracts/README.md). A full example is [contracts/examples/synthetic-wall.analysis.json](../contracts/examples/synthetic-wall.analysis.json).

### Example input: recorded detections

Coordinates refer to the upright photo, as `pixel` or `normalized` values. Boxes are `[x1, y1, x2, y2]`. `mask_polygon` is optional and is preferred for colour sampling. If `image_size` is given, it must match the photo. The run rejects:
- non-finite values
- coordinates outside the image
- zero-area boxes
- duplicate IDs

```json
{
  "coordinate_space": "pixel",
  "image_size": { "width": 640, "height": 480 },
  "model_id": "synthetic-fixture",
  "model_version": "1",
  "detections": [
    { "id": "hold-red-left", "bbox": [105, 120, 157, 167], "detection_score": 0.98 },
    { "id": "volume-shared", "bbox": [275, 140, 365, 230], "is_volume": true, "detection_score": 0.83,
      "mask_polygon": [[280, 145], [360, 145], [360, 225], [280, 225]] }
  ]
}
```

### Example output (excerpt; synthetic wall, built-in detector)

```json
{
  "schema_version": "1.2",
  "region": null,
  "image": { "width": 1200, "height": 1500, "orientation": "upright", "coordinate_space": "normalized" },
  "model": { "id": "classical-color", "version": "1.0.0", "kind": "heuristic",
             "inference_performed_locally": true, "score_semantics": "heuristic", "...": "..." },
  "warnings": ["Built-in colour detector: holds that match the wall colour, grey volumes and shadowed holds can be missed. Review every proposal."],
  "holds": [{
    "id": "hold-001",
    "bbox": { "x": 0.112308, "y": 0.078907, "width": 0.044917, "height": 0.03984 },
    "polygon": [[0.130375, 0.0793], [0.11475, 0.090233], "..."],
    "center": { "x": 0.134767, "y": 0.098827 },
    "area": 0.00128735,
    "color": { "label": "red", "neutral": false, "rgb": [214, 36, 40], "hsv": [179.1, 212.0, 214.0],
               "hue_spread": 0.4, "confidence": 0.742, "sample_source": "mask",
               "chalk_likely": false, "background_contamination_likely": false },
    "detection_score": 0.99, "is_volume": false, "source": "detector",
    "detector_class": "hue-179", "flags": [], "problem_ids": ["problem-001"]
  }],
  "problems": [{
    "id": "problem-001", "display_name": "Red · left", "color_label": "red", "color_rgb": [213, 36, 40],
    "hold_ids": ["hold-001", "hold-002", "hold-005", "hold-009"],
    "ambiguous_hold_ids": [], "shared_hold_ids": [],
    "confidence_grouping": 0.731, "flags": [], "needs_start_finish": false,
    "bbox": { "x": 0.0332, "y": 0.078907, "width": 0.124025, "height": 0.307033 },
    "position_label": "left"
  }]
}
```

`detection_score` and `confidence_grouping` come from different stages. Never merge them into one "accuracy" figure.

### HTTP API (local server)

| Endpoint | Purpose |
| --- | --- |
| `POST /analyse` | Takes a multipart form with `image`, plus optional `detector`, `sensitivity`, `detections` (a JSON file) and `region` (`{"x","y","width","height"}` as fractions; only that area is analysed). Returns the analysis document. Errors: bad input gives 422, a file over 30 MB gives 413, and a model failure gives 503. |
| `POST /api/outline` | Takes JSON `{ "key", "point" }` or `{ "key", "box" }` in whole-photo fractions and returns one outlined hold (`bbox`, `polygon`, `center`, `area`, `color`, `detection_score`, `is_volume`, `flags`). `key` is the `X-Outline-Key` header of a Segment Anything `/analyse` response. Errors: a tap outside the scanned area or on no hold gives 422; a photo the server no longer holds (it keeps the last 4, in memory only) gives 410. |
| `POST /api/refine` | Takes JSON `{ "analysis", "problem_id", "start_ids", "finish_ids" }` and returns the narrowed problem. |
| `GET /api/health` | Returns the schema version, the sensitivities, and which detectors are available (including whether an ONNX model is configured). |

The future Expo app can call `/analyse` on this server over the LAN during development. The web client's network code is isolated in [web/js/api.js](web/js/api.js), so that is the adapter to replace with on-device inference later.

## Evaluate against your own labels

This is how to find out how well hold detection works on *your* walls, and whether a change helps.

**Label a photo (about 2–5 minutes each).**

1. Put the photo in `vision/photos/` (ignored by Git) and open it in the PC prototype. Frame the part you care about, or use the whole photo.
2. On the "Which one are you climbing?" screen, choose **Label every hold** in the developer panel. Every outline starts marked.
3. Tap each outline that is not a hold (a shadow, tag, wall patch, person) to unmark it. Use **+ Add hold** and tap each hold it missed; on a busy wall, zoom in with the scroll wheel first. Volumes count as holds. **Undo** works.
4. Choose **Download labels** and move `NAME.reference.json` next to the photo in `vision/photos/`.

The labels record the framed area, so the photo is scored inside the same frame later. They are *complete*: anything not marked is not a hold, which makes precision meaningful.

**Score every labelled photo:**

```bash
vision/.venv/Scripts/python.exe -m vision.evaluate --photos vision/photos --out vision/output/eval
```

It runs the detector (`--detector sam` by default, or `classical`; `--sensitivity`) on each photo that has labels and prints holds found and marked, precision, recall and seconds per photo, plus totals. `--out` also writes each analysis and a review image: green outlines matched a label, red ones are extra, yellow boxes are labelled holds it missed. `--json` prints the full result. Send me the table, or the review images if you're happy to share them, and I can tune against your walls instead of public photos.

**One problem at a time.** To score the ≤ 2-corrections gate for a problem, fix that problem completely on the check screen, then choose **Reference for evaluate.py**. That reference marks one problem only, so its precision is not reported. Score it against a saved analysis:

```bash
vision/.venv/Scripts/python.exe -m vision.evaluate \
  --analysis vision/output/wall/wall.analysis.json \
  --reference vision/photos/wall.reference.json
```

**From the iPhone app.** Problems marked on the phone work as references too. In the app, open a problem's ⋯ menu and choose **Export problem (JSON)**, then **Share photo**. Put both files in one folder; they share a name, such as `V3-crimps.problem.json` and `V3-crimps.jpg`. Then score the folder with `--photos`. The export's `reference` block is read and the rest is ignored, so each phone problem counts as a one-problem reference. On 20 Dec 2026 an export of the synthetic wall's purple problem, made by the app's export code under Jest (not on a phone), was scored this way with `--detector classical`: 7 of 7 marked holds matched. That shows the files pair up and parse; it says nothing about real walls.

A hold counts as matched when the boxes overlap at IoU ≥ 0.3, which you can change with `--iou`. For each reference problem, *corrections* = missing holds + extra holds in the best-matching proposal. The PRD gate is that at least 80% of clear single-colour problems need ≤ 2 corrections.

## Tests

```bash
vision/.venv/Scripts/python.exe -m pytest vision/tests
```

On 2026-12-18 (Python 3.12.10, Node 26, Windows 11), the 109 tests passed in about 25–40 seconds. One of them runs the real Segment Anything model on the synthetic wall; it is skipped until `./demo.sh get-model` has been run. The other SAM tests replace the model with a fake "perfect segmenter" (and a fake people detector), so they check this project's proposals, filters, scaling and de-duplication without the download. The pinned-download tests use local `file://` URLs, not the network. That count includes one pytest test that runs the 14 JavaScript beta tests with `node --test vision/tests/js`; it is skipped if Node.js isn't installed. They are deterministic and use no network or private photos. They cover:
- red hue wraparound; red vs pink kept separate
- neutral white, grey and black holds; chalk
- repeated colours split into separate problems; overlapping proposals flagged ambiguous; shared volumes
- empty detections; seven kinds of invalid coordinates; image-size mismatch; duplicate IDs
- EXIF orientation 6 producing upright normalised output
- mask-first colour sampling and box contamination
- classical detector:
  - a blank wall gives nothing
  - touching holds of different colours are split
  - tape and seams are ignored
  - black holds are found
- the synthetic-wall accuracy gate
- scoring a folder of labelled photos: complete and one-problem references, framed labels, review images, a missing photo; extra and missed holds listed
- ONNX: letterbox, decoding with NMS, end-to-end decoding, manifest SHA verification, and a full run with a fake session
- start/finish refinement
- the Segment Anything detector's rules, with the fake segmenter:
  - grade cards rejected, box volumes and small holds kept; chalk rejected only on dark walls
  - a soft grey patch is a shadow on a grey wall but a hold on a coloured wall
  - holds on a volume are tried, the volume's own texture is not
  - a busy wall earns more runs, a quiet one doesn't
  - climbers are outlined and nothing on them is kept; without the people model nothing changes
  - a second run on the same photo reuses its encoding; tap-to-outline, through the API too, including a framed scan
- colour: a loose outline on a white hold doesn't take the wall's colour; a hold is named by its lit side; with several walls, only the grey one measures the light; deep blue shade is still corrected
- the HTTP API and its error cases, including `.js` served as `text/javascript`
- the launcher: falling back to a free port when 8765 is busy, `no-cache` on UI files, and the entry points running as plain files
- framing:
  - small holds in a wide shot are found when framed
  - framed holds keep whole-photo coordinates
  - recorded detections are filtered to the frame
  - invalid frames are rejected, through the API and the CLI
- the beta planner:
  - starts and finishes on the right holds, moves one limb per step and only uses confirmed holds
  - split starts and two finish holds
  - traverses and reach limits
  - an honest failure when the finish is out of reach
  - another option, the start/finish guess and the scale estimate
  - refusing huge merged proposals within its time budget
- schema drift

The VS Code test explorer is configured to use these tests ([.vscode/settings.json](../.vscode/settings.json)).

## Results so far (honest)

**Synthetic wall** (`python -m vision.fixtures.make_sample --wall`): a generated 1200×1500 image with 32 reference holds, 6 problems and two separate red problems, scored with `vision.evaluate`.
- 31 of 32 holds were matched, with no false positives: precision 1.00, recall 0.97. The miss is the grey volume on the grey wall.
- All 6 problems were proposed with 0 corrections.
- The run took about 270 ms on this PC.

This shows the pipeline works end to end. It says **nothing** about real gym accuracy, because the image was drawn to be easy.

**Recorded fixture** (`sample_detections.json`): 5 detections became "Red · left" and "Blue · right", each flagged `shared_volume` for the volume between them. `inference_performed_locally` is false, as expected.

**Five public wall photos** from Wikimedia Commons, all CC0 or CC BY 4.0. They were downloaded to a temporary folder, not into the repository, and have no ground truth. **These observations are qualitative, not metrics.**
- Analysis took about 0.2–0.4 s per photo at 1280–1920 px.
- Most saturated holds were found.
- Missed: grey holds, holds close to the wall colour, holds in shade, and grey volumes.
- When the wall does not fill the frame, false detections came from sky, grass, roof beams, mats, benches, signs, tape markers and rock-shadow lines. An outdoor boulder with few coloured holds still produced 64 detections, mostly background.
- At a gym that marks routes with tape rather than hold colour, colour clusters became very large (37 red, 26 yellow) and were correctly flagged `possibly_merged`. Colour grouping cannot separate those routes; that is what the start/finish step is for.
- No private gym photos were available, so real accuracy and the ≤2-corrections gate remain **unverified**.

**Framing.** A test builds a 4000×3000 "whole wall" photo with 8 holds about 22 px across.
- Whole photo: none of the holds are found, because shrinking to 1280 px leaves them as noise.
- Framed area: all 8 are found.

On the UGA public photo, framing the central section gave 74 holds instead of about 101, and removed the mats and wall edges from the analysis.

**Beta planner on the public photos.** The planner ran on 43 proposals of 3 or more holds, with the start and finish guessed.
- It produced a plan for 38. The other 5: 4 had no chain of holds within reach, and 1 was a merged 95-hold cluster it refused.
- Each plan took 0–0.8 s.
- "Planned" only means a chain of reachable contacts exists. **Nobody has checked whether these sequences are good beta**; that needs climbers on real problems.

**Segment Anything detector (added 2026-12-15).** It was measured on the same files, on this PC (12-thread laptop CPU).
- **Synthetic wall:** 32 of 32 holds matched, precision 1.00, recall 1.00, including the grey volume the colour detector misses (it scores 0.97 recall). It took about 18 s. On its own, the bolt-hole grid would have added about 96 false detections; the bolt-hole filter removed them.
- **Klatovy outdoor wall (CC0), framed to the wall (42% × 43% of the photo):** 183 holds against 101 for the colour detector. This is visual inspection, not ground truth.
  - White, cream and dark-grey holds, which the colour detector never proposed, are now outlined.
  - So are the triangular volumes, and long red holds have whole outlines instead of fragments.
  - Sky, trees and gravel at the frame edges are no longer detected.
  - It took 16–21 s. A run with no limit found 186 masks in 42 s, so the 320-run budget keeps most of them.
- **A tight frame on the same wall (12% × 15%):** every visible hold was outlined, plus the volume as a separate outline, in about 8 s.
- **Luch (unframed, CC BY):** holds and volumes are well outlined, but roof beams, a tree, a banner and a sail were also outlined. Frame the wall.
- **Colour names in shade:** the blue shade cast made 69 of 183 holds "blue". After the wall white balance, it was 36, closer to the roughly 20–25 truly blue holds I can see, and green holds stopped reading as teal. Shaded off-white holds now read as "brown" instead, so colour naming in outdoor shade is still weak. Indoor gym light should be easier, but that is **unverified**.
- **Still no ground truth on real gym photos, so real precision, recall and the ≤2-corrections gate are still unmeasured.**

**Indoor round (2026-12-16).** Eight Creative Commons indoor gym photos from Wikimedia Commons (kept outside the repository) were run through the Segment Anything detector, unframed. Every result was inspected by eye. **This is qualitative, not a measurement.** Fixes made in this round:
- **Grade cards.** They were outlined as holds, together with their black frames and coloured grade icons. No card is outlined any more on the two photos where they were most visible, and on the third most are gone. Box-shaped volumes stay, because a card also needs print (black and white, or bright paper in a dark frame).
- **Holds a climber was touching.** The climber's arm cut them out of the wall mask, so they were tried last and never reached. Colour-detector points now go first.
- **Big black volumes at the frame edge.** These were missed. A retry with the bounding box of SAM's unsure answer now outlines them.
- **Whole wall sections and frame-cut wall panels.** These were outlined as "volumes" and are now rejected.
- **A second wall section** at another angle or colour is now part of the wall, so its holds are tried early and its colour counts as wall.
- **Chalk smudges** on black walls are rejected. The first version of that rule also rejected light grey holds on the grey outdoor wall (26 of them). It is now limited to dark walls.

What is still wrong:
- **Climbers.** Body, shoes, cap and chalk bag are outlined as holds or volumes. This is now the largest source of false detections on photos with people in them. Nothing in the pipeline knows what a person is: delete those outlines by hand, or photograph the wall without people. *(Mostly fixed later the same day with a people detector; see "Climbers" below.)*
- **Small holds in wide shots** are still missed. On a whole-gym photo the bigger cause was the run limit (see below).
- **A few tags and odd wall patches** still get through.

Timing: 8–17 s per photo on this PC. Regressions checked:
- Synthetic wall: precision 0.97, recall 1.00 (one extra outline).
- Framed Klatovy wall: about 180 holds, as before. The triangular volumes and grey holds are still found.

**Busy walls and colour names (2026-12-16, later the same day).** The same photos, inspected by eye again. **Qualitative, not a measurement.**
- **Whole-gym photo (Atoll, about 300 holds).** It had 916 proposals but stopped at the 320-run limit while 83% of runs were still finding a new hold. It was the run limit, not hold size, that left holds out. With the busy-wall extension it makes 384 runs and finds 290 holds instead of 261, in 14–16 s (24 s while other programs were busy). White holds on the grey wall that were missing are now outlined. In an earlier run with no limit, 1 run in 10 found a new hold between runs 400 and 450, and almost none after that, so the extension stops near the useful end.
- **Framing still matters on a busy wall.** Each quarter of the Atoll photo was also framed on its own. The four framed scans found 355 holds against 290 for the whole photo: 4–41% more per quarter, most of them small holds (under 40 px across), but in 35 s instead of 15. When a whole-photo scan finds 120 holds or more, the pick screen now suggests going back and framing the problem.
- **Blue holds on a yellow wall, out of focus,** were rejected as shadows: their blurred rims are grey. Four of the five I checked are now found.
- **White foot chips on a navy panel** were skipped as "texture" once the panel was outlined as a volume. They are now tried; the ones near the bottom of the panel are still not reached before the run ends.
- **The mats photo** (a whole boulder, unframed) went from 148 to 196 holds, mostly on the lower half of the boulder. It also outlined the red curtain behind it as a volume.
- **Colour names on Atoll.** White holds on the blue wall used to be named blue (113 "blue" holds): their outlines run slightly wide, and the rim is blue wall. Colours are now sampled inside the rim, and the light correction uses the grey wall instead of the median of yellow, grey and blue walls. Result: 82 blue, 58 grey, 5 white. Some pale holds lit by the blue wall are still called blue. Naming light and dark by the lit side then moved 18 of those greys to white.
- **Yellow holds in their own shadow** (the big yellow holds in two photos) were named brown. They are now yellow. On the shaded Klatovy wall, about 20 holds moved from brown to orange: by eye, half are cream and half dull yellow, so neither name was right before or after. Correcting only part of the light cast helped some photos and hurt others, so the full correction stays. Colour names in shade still need labelled photos to tune.
- **Klatovy (framed):** the shade correction had stopped applying, because the wall measured slightly bluer than the 0.30 limit allowed. Cool tints now get a 0.40 limit. 31 holds are named blue, against roughly 20–25 truly blue ones I can see; 61 without the correction.
- The other six indoor photos gave the same hold counts as before.

**Climbers (2026-12-16, after the people detector).** Seven of the indoor photos show people: 11 in all, climbing, standing on the mats, or in a doorway. **Qualitative, not a measurement.**
- The people detector found all 11 (scores 0.65–0.93) and nothing else above 0.6. The closest false alarm was a black volume at 0.51.
- Segment Anything's outline of each person, prompted with their box, covered hair, cap, clothes and shoes and left out the hold in their hand.
- On the six photos with a climber on the wall, the body, arm, leg, shoe and cap outlines are gone: 4–12 masks per photo were dropped (some were duplicates of each other). The outlines of people standing on the mats went too. Holds the climbers were touching stayed, including a small hold inside a climber's hand.
- Still wrong: a chalk bag hanging away from the body was kept as a hold. Holds hidden behind a climber can't be found, and the analysis now says so.
- Cost: 0.1–0.3 s per photo.

## Limitations

- The Segment Anything detector is slow on a CPU (5–25 s per photo). It is not climbing-specific: without the optional people detector, people on the wall (body, shoes, chalk bags) are outlined as holds; with it, a chalk bag can still be. Some stickers, tags, hold-shaped background and shadows still pass its filters. Holds smaller than about 1% of the frame width are often missed in wide shots, and a whole gym wall can need more runs than the time budget allows (frame tighter). Its rules were tuned on public photos and the synthetic wall, not on your gym.
- The classical detector is a heuristic. It relies on holds differing in colour from the wall, so it misses holds the same colour as the wall, grey volumes on grey walls, and dark holds in shadow. Without cropping, it picks up background objects.
- It detects boxes and outlines, not holds as 3D objects: it cannot tell hold faces apart or know which side is usable.
- Grouping uses only colour and distance. Routes marked by tape or tags, mixed-colour circuits, or same-colour problems that interleave need the climber to confirm them.
- The ONNX adapter is tested with synthetic outputs only, because no real model is available. Mask decoding is not implemented.
- Colour names come from fixed hue bands. Unusual gym palettes (for example two greens) may share a name; the RGB value is kept, so the app can show the actual swatch.
- The PC prototype stores data in one browser's IndexedDB on one PC. It has no accounts or sync, and a reanalysed photo creates a new snapshot.
- The suggested beta is a hypothesis built from hold positions alone. It has not been checked against how climbers actually climb these problems. A photo cannot establish optimal beta.
- Framing is a rectangle. A problem that zig-zags across a wide wall still brings in neighbouring holds; the start/finish step narrows those.

## Architecture decisions that matter later

- **Swappable detector.** All detectors share one interface: `detect(rgb) -> list[Detection]` plus `ModelInfo` provenance. A Core ML or Apple Vision detector on the iPhone produces the same records. ARKit/LiDAR can later add depth or surface normals to a `Detection` without changing grouping.
- **Coordinates are normalised to the upright original.** Any viewer (web, Expo, SwiftUI or AR) applies its own fit, zoom and pan. Photos of different resolutions compare directly, and saved holds survive re-rendering.
- **Snapshots plus edits, not overwrites.** A saved problem keeps the analysis it came from, the climber's confirmed membership and an edit log. A better detector later can propose updates without erasing what a climber confirmed. The edit log is also training data.
- **Separate confidences.** Detector score, colour confidence and grouping confidence stay separate. A low grouping confidence prompts for start/finish; it never silently drops holds.
- **One contract, generated schema.** TypeScript types for `mobile/` should be generated from `contracts/analysis.schema.json`. Bump `schema_version` on breaking changes.
- **Server and on-device paths.** During Expo development the phone can call this FastAPI server. For release, the same contract can come from an on-device Core ML model, so the app works offline and photos never leave the phone. Expo Go cannot run custom native ML modules, so on-device inference will need a development build at that stage.
- **Provenance enforced in code.** Models need a pinned hash, licence and source before they run.

## Licensing notes for dependencies

Direct dependencies are MIT, BSD or Apache-2.0; [requirements.txt](requirements.txt) has the details. `certifi` is MPL-2.0. `opencv-python` wheels bundle FFmpeg (LGPL) and Qt; since the server needs no GUI, switching to `opencv-python-headless` is a reasonable choice before anything ships. The Geist font in `web/fonts/` is under the SIL Open Font License; its licence file is included.

## Next practical experiment

1. **Photograph two gyms with consent.** Take 10–20 photos per gym, straight on, with the wall filling the frame, and store them in `vision/photos/`.
2. **Label them** with **Label every hold** (see [Evaluate against your own labels](#evaluate-against-your-own-labels)), and for a few clear problems per photo also export a one-problem reference. Note how long labelling takes, which the PRD cares about.
3. **Score them** with `python -m vision.evaluate --photos vision/photos`, `sam` against `classical` at each sensitivity, and record precision, recall, seconds per photo and the ≤2-corrections rate in this README.
4. **Then train a fast detector from SAM's outlines.** SAM is too slow to run hundreds of times per photo on a phone. Its corrected outlines are good training labels, though. Train an Apache-2.0 detector (RF-DETR or D-FINE) on them plus permissively licensed data, export it to ONNX (`--detector onnx`, scored against the same references) and later to Core ML for the app.
5. **Try the beta with climbers.** On 5–10 problems they have sent, compare the suggested sequence with what they actually did. Count the moves that match, and note which cues helped. This is the PRD's gate before showing beta publicly.
6. **Then start `mobile/`** with Expo Router and SQLite, calling `/analyse` over `--lan`. `web/js/beta.js` and `web/js/geometry.js` are pure functions that move across to TypeScript unchanged.

## File map

```
vision/
  server.py            FastAPI app + static PC prototype (python -m vision.server)
  cli.py               batch CLI
  analyzer.py          upright loading, colour sampling, document assembly
  color.py             circular hue stats, chalk/shadow handling, colour names
  grouping.py          colour clustering, spatial split, flags, start/finish refine
  render.py            annotated overview, detections and per-problem previews
  contract.py          Pydantic models -> contracts/analysis.schema.json
  evaluate.py          precision / recall / corrections; scores a folder of labelled photos
  detectors/           base interface, classical, sam_holds (Segment Anything), people (climbers), onnx_yolo, recorded
  fetch_model.py       pinned, SHA-256-verified model downloads (./demo.sh get-model)
  models/              downloaded weights; ignored by Git
  fixtures/            sample image + recorded detections; synthetic wall + truth
  web/                 phone-frame UI (index.html, app.js, app.css, js/, fonts/)
  web/js/beta.js       suggested-beta planner (pure, no DOM; ports to the Expo app)
  tests/               pytest suite; tests/js/ holds the Node tests for beta.js
  demo_server.py       kept as a shim for the old command; runs vision.server
demo.sh                one-command start for Git Bash (repository root)
```
