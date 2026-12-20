// Commit PC prototype. Screens follow DESIGN.md: Scan (frame) -> Pick a problem -> Check holds -> Project -> Beta.
// Analysis goes through js/api.js (local HTTP); saved problems stay in this browser (js/store.js).
import { analysePhoto, canOutline, fetchHealth, fetchSample, outlineHold, refineProblem } from "./js/api.js";
import { guessEndpoints, LIMBS, LIMB_NAMES, planBeta, samePlan } from "./js/beta.js";
import { aspectFit, clamp, holdOutline, positionLabel, unionBox } from "./js/geometry.js";
import { deleteProject, listProjects, saveProject } from "./js/store.js";
import { WallView } from "./js/wall-view.js";

const $ = (selector) => document.querySelector(selector);
const WALL_STYLES = ["Slab", "Vertical", "Overhang", "Roof", "Mixed", "Unsure"];
const STALL_MS = 20000;
const BUSY_WALL_HOLDS = 120; // above this, a whole-photo scan suggests framing

const state = {
  photo: null, // { blob, url, name, width, height, synthetic }
  frame: null, // the box being dragged on Scan, fractions of the photo
  region: null, // the framed area sent with the last analysis (null = whole photo)
  framing: false,
  analysis: null,
  roundTripMs: null,
  clientWarnings: [],
  controller: null,
  stallTimer: null,
  selectedProblemId: null,
  draft: null,
  undo: [],
  mode: "holds",
  project: null,
  settings: { detector: "classical", sensitivity: "medium", detectionsText: null },
  view: { showIds: false, showAll: false },
  inspect: null,
  outlining: false, // a tap-to-outline request is in flight
};

// ---------- helpers
const capitalise = (text) => (text ? text[0].toUpperCase() + text.slice(1) : "");
const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);
const stem = (name) => (name || "wall").replace(/\.[^.]+$/, "").replace(/[^\w.-]+/g, "-");

function toast(message) {
  const element = $("#toast");
  element.textContent = message;
  element.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (element.hidden = true), 2800);
}

function download(name, content, type = "application/json") {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The photo could not be read"));
    image.src = url;
  });
}

const holdMap = (holds) => new Map(holds.map((hold) => [hold.id, hold]));
const climbingHolds = (problem) => {
  const holds = holdMap(state.analysis.holds);
  return problem.hold_ids.filter((id) => !holds.get(id)?.is_volume);
};
const proposals = () => state.analysis.problems.filter((problem) => climbingHolds(problem).length >= 2);
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const WHOLE = { x: 0, y: 0, width: 1, height: 1 };

// ---------- screens
const screens = ["scan", "pick", "check", "project", "beta", "projects"];
let current = "scan";
function show(name) {
  if (current === "beta" && name !== "beta") stopBetaPlayback();
  for (const screen of screens) $(`#screen-${screen}`).hidden = screen !== name;
  $("#device").dataset.screen = name;
  current = name;
  updateInspector();
}

/** Zoom a wall view onto some holds (or the analysed region) right after its screen is shown. */
function focusView(view, boxes, { pad = 0.2, maxZoom = 4, animate = false } = {}) {
  const usable = boxes.filter(Boolean);
  if (!view.ensureLayout()) return;
  if (!usable.length) {
    view.resetView();
    return;
  }
  view.zoomTo(unionBox(usable, 0), { pad, maxZoom, animate });
}

const pickView = new WallView($("#pickWall"), {
  onTapHold: (hold) => {
    const problem = problemForHold(hold.id);
    state.inspect = { type: "hold", id: hold.id };
    if (problem) selectProblem(problem.id, false);
    else toast("That hold isn't in a proposal. Use Mark holds myself to add it.");
    updateInspector();
  },
  onTapBlank: () => selectProblem(null),
});
const checkView = new WallView($("#checkWall"), {
  onTapHold: (hold) => tapCheckHold(hold),
  onTapBlank: (point) => {
    if (state.mode === "add") addHoldAt({ point }, defaultBoxAt(point));
    else toast("Long-press blank wall, or use + Add hold, to add a hold");
  },
  onLongPress: (point) => addHoldAt({ point }, defaultBoxAt(point)),
  onDrawBox: (box) => addHoldAt({ box }, box),
});
const projectView = new WallView($("#projectWall"), {
  onTapHold: (hold) => {
    state.inspect = { type: "hold", id: hold.id };
    updateInspector();
  },
});
const betaView = new WallView($("#betaWall"), {
  onTapHold: (hold) => {
    state.inspect = { type: "hold", id: hold.id };
    updateInspector();
  },
});

// ---------- scan
function setScanStatus(kind, message = "") {
  $("#progress").hidden = kind !== "progress";
  $("#stall").hidden = kind !== "stall";
  $("#progressManual").hidden = true;
  if (kind === "progress") $("#progressLabel").textContent = message;
  if (kind === "stall") $("#stallMessage").textContent = message;
}

async function choosePhoto(file, { synthetic = false, name } = {}) {
  if (!file) return;
  const fileName = name || file.name || "photo.jpg";
  if (/heic|heif/i.test(file.type) || /\.hei[cf]$/i.test(fileName)) {
    toast("HEIC isn't supported here. Export the photo as JPEG.");
    return;
  }
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) {
    toast("Choose a JPEG, PNG or WebP photo");
    return;
  }
  const url = URL.createObjectURL(file);
  let image;
  try {
    image = await loadImage(url);
  } catch (error) {
    URL.revokeObjectURL(url);
    toast(error.message);
    return;
  }
  if (state.photo && state.photo.url !== projectPhotoUrl) URL.revokeObjectURL(state.photo.url);
  state.photo = { blob: file, url, name: fileName, width: image.naturalWidth, height: image.naturalHeight, synthetic };
  state.analysis = null;
  state.draft = null;
  state.project = null;
  state.selectedProblemId = null;
  state.inspect = null;
  state.region = null;
  $("#scanPreview").src = url;
  $("#scanPreview").hidden = false;
  $("#viewfinderHint").hidden = true;
  if (synthetic) runAnalysis();
  else startFraming();
}

// Framing: a wide shot shrinks every hold, and the floor, mats and ceiling add false ones. The climber
// drags a box around the problem and only that part is analysed, at full detail.
function startFraming() {
  if (!state.photo) return;
  state.controller?.abort();
  state.framing = true;
  state.frame = { ...(state.region || WHOLE) };
  setScanStatus(null);
  $("#viewfinder").classList.add("framing");
  $("#frameBox").hidden = false;
  $("#frameControls").hidden = false;
  $("#scanControls").hidden = true;
  $("#sampleButton").hidden = true;
  $("#scanPrompt").textContent = "Drag the corners around the problem, start to finish";
  show("scan");
  layoutFrame();
}

function stopFraming() {
  state.framing = false;
  $("#viewfinder").classList.remove("framing");
  $("#frameBox").hidden = true;
  $("#frameControls").hidden = true;
  $("#scanControls").hidden = false;
  $("#sampleButton").hidden = false;
  $("#scanPrompt").textContent = "Fit the start and finish in frame";
}

function resetScan() {
  stopFraming();
  state.controller?.abort();
  setScanStatus(null);
  $("#scanPreview").hidden = true;
  $("#scanPreview").removeAttribute("src");
  $("#viewfinderHint").hidden = false;
  show("scan");
}

/** Where the photo is drawn inside the viewfinder (object-fit: contain), in viewfinder pixels. */
function photoRect() {
  const box = $("#viewfinder").getBoundingClientRect();
  const fit = aspectFit(box.width, box.height, state.photo.width, state.photo.height);
  return { ...fit, box };
}

function layoutFrame() {
  if (!state.framing || !state.photo) return;
  const { left, top, width, height } = photoRect();
  const frame = state.frame;
  Object.assign($("#frameBox").style, {
    left: `${left + frame.x * width}px`,
    top: `${top + frame.y * height}px`,
    width: `${frame.width * width}px`,
    height: `${frame.height * height}px`,
  });
}

const MIN_FRAME = 0.08;
function setFrame(x1, y1, x2, y2) {
  const left = clamp(Math.min(x1, x2), 0, 1);
  const top = clamp(Math.min(y1, y2), 0, 1);
  const right = clamp(Math.max(x1, x2), 0, 1);
  const bottom = clamp(Math.max(y1, y2), 0, 1);
  state.frame = {
    x: Math.min(left, 1 - MIN_FRAME),
    y: Math.min(top, 1 - MIN_FRAME),
    width: Math.max(MIN_FRAME, right - Math.min(left, 1 - MIN_FRAME)),
    height: Math.max(MIN_FRAME, bottom - Math.min(top, 1 - MIN_FRAME)),
  };
  layoutFrame();
}

function moveCorner(corner, x, y) {
  const { x: fx, y: fy, width, height } = state.frame;
  const right = fx + width;
  const bottom = fy + height;
  if (corner === "tl") setFrame(Math.min(x, right - MIN_FRAME), Math.min(y, bottom - MIN_FRAME), right, bottom);
  if (corner === "tr") setFrame(fx, Math.min(y, bottom - MIN_FRAME), Math.max(x, fx + MIN_FRAME), bottom);
  if (corner === "bl") setFrame(Math.min(x, right - MIN_FRAME), fy, right, Math.max(y, fy + MIN_FRAME));
  if (corner === "br") setFrame(fx, fy, Math.max(x, fx + MIN_FRAME), Math.max(y, fy + MIN_FRAME));
}

let frameGesture = null;
function framePoint(event) {
  const { left, top, width, height, box } = photoRect();
  return { x: (event.clientX - box.left - left) / width, y: (event.clientY - box.top - top) / height };
}

function analyseFrame(useWhole = false) {
  const frame = state.frame || WHOLE;
  const whole = useWhole || (frame.width >= 0.99 && frame.height >= 0.99);
  state.region = whole ? null : { ...frame };
  stopFraming();
  runAnalysis();
}

async function runAnalysis() {
  const photo = state.photo;
  if (!photo) return;
  if (state.settings.detector === "recorded" && !state.settings.detectionsText) {
    toast("Load a detections JSON file in the inspector first");
    return;
  }
  state.controller?.abort();
  const controller = new AbortController();
  state.controller = controller;
  show("scan");
  const outlines = state.settings.detector === "sam";
  setScanStatus("progress", outlines ? "Finding holds… about 5–25 seconds" : "Finding holds…");
  clearTimeout(state.stallTimer);
  state.stallTimer = setTimeout(() => {
    $("#progressLabel").textContent = outlines
      ? "Still working. Framing a smaller area is faster."
      : "Still working. Large photos take longer.";
    $("#progressManual").hidden = false;
  }, outlines ? 2.5 * STALL_MS : STALL_MS);
  const started = performance.now();
  try {
    const analysis = await analysePhoto(photo.blob, photo.name, { ...state.settings, region: state.region }, controller.signal);
    if (controller !== state.controller) return;
    state.roundTripMs = performance.now() - started;
    state.analysis = analysis;
    state.clientWarnings = [];
    if (state.region && !analysis.region) {
      state.clientWarnings.push("The server analysed the whole photo, not the frame. Restart ./demo.sh to load the latest server.");
      toast("Server is out of date: restart ./demo.sh");
    }
    if (analysis.image.width !== photo.width || analysis.image.height !== photo.height) {
      state.clientWarnings.push(
        `Browser shows ${photo.width}×${photo.height} but the analysis used ${analysis.image.width}×${analysis.image.height}. Overlays may be misaligned.`,
      );
    }
    setScanStatus(null);
    openPick();
    // The Segment Anything detector leaves climbers out and says so (vision/detectors/sam_holds.py).
    if ((analysis.warnings || []).some((text) => /(person was|people were) found in the photo/.test(text))) {
      toast("Climbers were left out. Holds behind them can't be found.");
    }
  } catch (error) {
    if (controller !== state.controller) return;
    setScanStatus("stall", error.name === "AbortError" ? "Analysis cancelled. Your photo is still here." : error.message);
  } finally {
    clearTimeout(state.stallTimer);
    if (controller === state.controller) state.controller = null;
    updateInspector();
  }
}

function cancelAnalysis() {
  const controller = state.controller;
  state.controller = null;
  controller?.abort();
  clearTimeout(state.stallTimer);
  setScanStatus("stall", "Analysis cancelled. Your photo is still here.");
}

function emptyAnalysis(photo) {
  return {
    schema_version: "1.2",
    region: state.region,
    image: { width: photo.width, height: photo.height, orientation: "upright", coordinate_space: "normalized" },
    model: { id: "manual", version: "1", kind: "recorded", inference_performed_locally: false, score_semantics: "none", license: null, source: null, parameters: {} },
    holds: [],
    problems: [],
    warnings: ["Marked by hand; no detection ran."],
    timings_ms: {},
  };
}

function markManually() {
  if (!state.photo) return;
  const controller = state.controller;
  state.controller = null;
  controller?.abort();
  clearTimeout(state.stallTimer);
  setScanStatus(null);
  if (!state.analysis) state.analysis = emptyAnalysis(state.photo);
  openCheck(null);
}

// ---------- pick a problem
function problemForHold(holdId) {
  const containing = state.analysis.problems.filter((problem) => problem.hold_ids.includes(holdId));
  containing.sort((a, b) => climbingHolds(b).length - climbingHolds(a).length);
  return containing[0] || null;
}

function openPick() {
  const { photo, analysis } = state;
  pickView.setPhoto(photo.url, analysis.image.width, analysis.image.height, `Wall photo ${photo.name}`);
  $("#pickSampleTag").hidden = !photo.synthetic;
  state.selectedProblemId = null;
  renderPick();
  show("pick");
  focusView(pickView, [analysis.region], { pad: 0.03, maxZoom: 6 });
}

function selectProblem(id, inspectProblem = true) {
  state.selectedProblemId = id;
  if (inspectProblem) state.inspect = id ? { type: "problem", id } : null;
  renderPick();
  updateInspector();
  $(`#problemChips [data-id="${id}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  const problem = state.analysis.problems.find((item) => item.id === id);
  if (problem) focusView(pickView, [problem.bbox], { pad: 0.3, maxZoom: 3.5, animate: true });
  else focusView(pickView, [state.analysis.region], { pad: 0.03, maxZoom: 6, animate: true });
}

function renderPick() {
  const analysis = state.analysis;
  const list = proposals();
  const selected = analysis.problems.find((problem) => problem.id === state.selectedProblemId);
  const chips = $("#problemChips");
  chips.replaceChildren();
  for (const problem of list) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = `chip${problem.needs_start_finish ? " uncertain" : ""}`;
    chip.dataset.id = problem.id;
    chip.setAttribute("role", "option");
    chip.setAttribute("aria-selected", String(problem.id === state.selectedProblemId));
    const swatch = document.createElement("span");
    swatch.className = "swatch";
    swatch.style.background = `rgb(${problem.color_rgb.join(",")})`;
    const count = document.createElement("span");
    count.className = "count";
    count.textContent = climbingHolds(problem).length;
    chip.append(swatch, problem.display_name, count);
    chip.setAttribute("aria-label", `${problem.display_name}, ${plural(climbingHolds(problem).length, "hold")}`);
    chip.addEventListener("click", () => selectProblem(state.selectedProblemId === problem.id ? null : problem.id));
    chips.append(chip);
  }

  const singles = analysis.problems.length - list.length;
  let detail = "Tap any hold, or choose below.";
  if (selected) detail = `${selected.display_name} · ${plural(climbingHolds(selected).length, "hold")}`;
  else if (!analysis.holds.length) detail = "No holds found. Mark them yourself.";
  else if (!list.length) detail = "No clear groups found. Tap a hold to start from it.";
  else if (singles) detail += ` ${plural(singles, "lone hold")} not grouped.`;
  $("#pickDetail").textContent = detail;

  const note = $("#pickNote");
  note.hidden = true;
  if (selected?.needs_start_finish) {
    note.textContent = `Another ${selected.color_label} line may share these holds. You'll mark the start and finish next.`;
    note.hidden = false;
  } else if (selected && climbingHolds(selected).length < 2) {
    note.textContent = "Only one hold found here. Add the rest on the next screen.";
    note.hidden = false;
  } else if (!selected && !analysis.region && analysis.holds.length >= BUSY_WALL_HOLDS) {
    // On a whole gym wall, framing a quarter of it found 4-41% more holds (vision/README.md, Results).
    note.textContent = "Busy wall. To catch small holds, go back and frame just your problem.";
    note.hidden = false;
  }
  $("#checkHoldsButton").disabled = !selected;

  const ids = analysis.holds.map((hold) => hold.id);
  const uncertain = new Set(analysis.holds.filter((hold) => hold.is_volume || (hold.detection_score ?? 1) < 0.45).map((hold) => hold.id));
  if (selected) {
    const members = new Set(selected.hold_ids);
    pickView.setScene({
      holds: analysis.holds,
      focusIds: members,
      strongIds: members,
      dashedIds: new Set(selected.ambiguous_hold_ids),
      showIds: state.view.showIds,
    });
  } else {
    pickView.setScene({ holds: analysis.holds, faintIds: new Set(ids), dashedIds: uncertain, showIds: state.view.showIds });
  }
}

// ---------- check holds
function draftFromProblem(problem) {
  if (!problem) {
    return { sourceProblemId: null, name: "My problem", colorLabel: null, holdIds: [], startIds: [], finishIds: [], manualHolds: [], wallStyle: null, edits: [], refined: false, needsStartFinish: false };
  }
  return {
    sourceProblemId: problem.id,
    name: problem.display_name,
    colorLabel: problem.color_label,
    holdIds: [...problem.hold_ids],
    startIds: [],
    finishIds: [],
    manualHolds: [],
    wallStyle: null,
    edits: [],
    refined: false,
    needsStartFinish: problem.needs_start_finish,
  };
}

/** A draft for labelling: every detected hold starts marked, and the climber fixes the rest. */
function labelDraft(analysis) {
  return { ...draftFromProblem(null), name: "Hold labels", holdIds: analysis.holds.map((hold) => hold.id), labelling: true };
}

function openCheck(problem, draft = null) {
  state.draft = draft || draftFromProblem(problem);
  state.undo = [];
  const { photo, analysis } = state;
  checkView.setPhoto(photo.url, analysis.image.width, analysis.image.height, `Wall photo ${photo.name}`);
  setMode(state.draft.needsStartFinish && !state.draft.refined ? "start" : "holds");
  $("#checkSheet").classList.remove("expanded");
  $("#sheetHandle").setAttribute("aria-expanded", "false");
  renderCheck();
  show("check");
  const holds = holdMap([...analysis.holds, ...state.draft.manualHolds]);
  const boxes = state.draft.holdIds.map((id) => holds.get(id)?.bbox);
  focusView(checkView, boxes.length ? boxes : [analysis.region], { pad: 0.25, maxZoom: 4 });
}

function setMode(mode) {
  state.mode = mode;
  checkView.setDrawMode(mode === "add");
  for (const button of document.querySelectorAll("#screen-check .segmented button")) {
    button.setAttribute("aria-checked", String(button.dataset.mode === mode));
  }
  $("#addHoldButton").setAttribute("aria-pressed", String(mode === "add"));
  const hints = {
    holds: "Tap to add or remove",
    start: "Tap the start hold. Tap another for a split start.",
    finish: "Tap the finish hold",
    add: canOutline(state.analysis) ? "Tap a missed hold to outline it, or drag a box around it" : "Drag over the hold, or tap its centre",
  };
  $("#checkHint").textContent = hints[mode];
}

function mutate(change, edit) {
  state.undo.push(JSON.stringify(state.draft));
  change(state.draft);
  if (edit) state.draft.edits.push({ ...edit, at: new Date().toISOString() });
  renderCheck();
}

function undo() {
  const previous = state.undo.pop();
  if (!previous) return;
  state.draft = JSON.parse(previous);
  renderCheck();
}

const without = (list, id) => list.filter((item) => item !== id);

function toggleMembership(holdId) {
  const member = state.draft.holdIds.includes(holdId);
  mutate(
    (draft) => {
      if (member) {
        draft.holdIds = without(draft.holdIds, holdId);
        draft.startIds = without(draft.startIds, holdId);
        draft.finishIds = without(draft.finishIds, holdId);
        draft.manualHolds = draft.manualHolds.filter((hold) => hold.id !== holdId);
      } else {
        draft.holdIds.push(holdId);
      }
    },
    { op: member ? "remove_hold" : "add_hold", hold_id: holdId },
  );
}

function toggleEndpoint(holdId, kind) {
  const key = kind === "start" ? "startIds" : "finishIds";
  const other = kind === "start" ? "finishIds" : "startIds";
  const on = state.draft[key].includes(holdId);
  mutate(
    (draft) => {
      if (on) {
        draft[key] = without(draft[key], holdId);
      } else {
        draft[key].push(holdId);
        if (draft.holdIds.length > 1) draft[other] = without(draft[other], holdId);
        if (!draft.holdIds.includes(holdId)) draft.holdIds.push(holdId);
      }
    },
    { op: `${on ? "unset" : "set"}_${kind}`, hold_id: holdId },
  );
  return !on;
}

async function tapCheckHold(hold) {
  state.inspect = { type: "hold", id: hold.id };
  updateInspector();
  if (state.mode === "holds") {
    toggleMembership(hold.id);
    return;
  }
  if (state.mode === "start" || state.mode === "finish") await setEndpoint(hold.id, state.mode);
}

/** Toggle a start or finish hold, then guide the climber: start -> finish -> narrowed membership. */
async function setEndpoint(holdId, kind) {
  const added = toggleEndpoint(holdId, kind);
  const draft = state.draft;
  if (added && kind === "start" && draft.needsStartFinish && !draft.finishIds.length) setMode("finish");
  if (draft.needsStartFinish && !draft.refined && draft.startIds.length && draft.finishIds.length) await refineDraft();
}

async function refineDraft() {
  const draft = state.draft;
  const detectorIds = new Set(state.analysis.holds.map((hold) => hold.id));
  const starts = draft.startIds.filter((id) => detectorIds.has(id));
  const finishes = draft.finishIds.filter((id) => detectorIds.has(id));
  if (!draft.sourceProblemId || !starts.length || !finishes.length) return;
  try {
    const result = await refineProblem(state.analysis, draft.sourceProblemId, starts, finishes);
    mutate(
      (target) => {
        target.holdIds = [...new Set([...result.hold_ids, ...target.startIds, ...target.finishIds, ...target.manualHolds.map((hold) => hold.id)])];
        target.refined = true;
      },
      { op: "refine_by_start_finish", hold_ids: result.hold_ids },
    );
    setMode("holds");
    const note = $("#checkNote");
    note.textContent = `Kept ${plural(state.draft.holdIds.length, "hold")} between your start and finish. Tap any mistakes.`;
    note.hidden = false;
  } catch (error) {
    toast(error.message);
  }
}

function defaultBoxAt(point) {
  const boxes = state.analysis.holds.filter((hold) => !hold.is_volume).map((hold) => hold.bbox);
  const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const aspect = state.analysis.image.width / state.analysis.image.height;
  const width = boxes.length ? median(boxes.map((box) => box.width)) : 0.05;
  const height = boxes.length ? median(boxes.map((box) => box.height)) : 0.05 * aspect;
  return {
    x: Math.min(Math.max(0, point.x - width / 2), 1 - width),
    y: Math.min(Math.max(0, point.y - height / 2), 1 - height),
    width,
    height,
  };
}

/**
 * Add a hold the detector missed. After a Segment Anything scan the server outlines it from the
 * tap or the dragged box (about 0.1 s); otherwise, or if it finds nothing there, a plain box is added.
 */
async function addHoldAt(prompt, fallbackBox) {
  const analysis = state.analysis;
  if (!canOutline(analysis)) {
    addManualHold(fallbackBox);
    return;
  }
  if (state.outlining) return; // one at a time
  state.outlining = true;
  $("#checkHint").textContent = "Outlining…";
  try {
    const outlined = await outlineHold(analysis, prompt);
    if (state.analysis !== analysis || !state.draft) return;
    addManualHold(outlined.bbox, outlined);
  } catch (error) {
    if (state.analysis !== analysis || !state.draft) return;
    addManualHold(fallbackBox, null, error.status === 422 ? "No outline found there, so a box was added" : `${error.message} A box was added.`);
  } finally {
    state.outlining = false;
  }
}

function addManualHold(box, outlined = null, message = null) {
  const draft = state.draft;
  const used = draft.manualHolds.map((hold) => Number(hold.id.slice(7)));
  const id = `manual-${String((used.length ? Math.max(...used) : 0) + 1).padStart(3, "0")}`;
  const hold = {
    id,
    bbox: box,
    polygon: outlined?.polygon || null,
    center: outlined?.center || { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    area: outlined?.area ?? box.width * box.height,
    is_volume: outlined?.is_volume || false,
    source: "manual",
  };
  if (outlined?.color) hold.color = outlined.color;
  if (outlined) hold.flags = outlined.flags || ["outlined_on_request"];
  mutate(
    (target) => {
      target.manualHolds.push(hold);
      target.holdIds.push(id);
    },
    { op: "create_hold", hold_id: id, bbox: box, outlined: Boolean(outlined) },
  );
  setMode("holds");
  toast(message || (outlined ? `Hold outlined${outlined.color ? ` (${outlined.color.label})` : ""}` : "Hold added"));
}

function renderCheck() {
  const { analysis, draft } = state;
  const holds = [...analysis.holds, ...draft.manualHolds];
  const byId = holdMap(holds);
  const selected = new Set(draft.holdIds);
  const source = analysis.problems.find((problem) => problem.id === draft.sourceProblemId);
  const uncertain = new Set([
    ...(source?.ambiguous_hold_ids || []),
    ...analysis.holds.filter((hold) => hold.is_volume || (hold.detection_score ?? 1) < 0.45).map((hold) => hold.id),
  ]);
  const area = source ? unionBox([source.bbox], 0.12) : { x: 0, y: 0, width: 1, height: 1 };
  const nearby = holds.filter((hold) => {
    if (selected.has(hold.id)) return false;
    if (state.view.showAll || !source) return true;
    const { x, y } = hold.center;
    return x >= area.x && x <= area.x + area.width && y >= area.y && y <= area.y + area.height;
  });
  const badges = [
    ...draft.startIds.map((holdId) => ({ holdId, text: "S" })),
    ...draft.finishIds.map((holdId) => ({ holdId, text: "F", offset: draft.startIds.includes(holdId) ? 1 : 0 })),
  ];
  checkView.setScene({
    holds,
    focusIds: selected,
    strongIds: selected,
    faintIds: new Set(nearby.map((hold) => hold.id)),
    dashedIds: uncertain,
    badges,
    showIds: state.view.showIds,
  });

  const labelling = Boolean(draft.labelling);
  $("#selectedCount").textContent = `${plural(selected.size, "hold")} ${labelling ? "marked" : "selected"}`;
  $("#undoButton").disabled = !state.undo.length;
  $("#screen-check .segmented").hidden = labelling;
  $("#saveButton").textContent = labelling ? "Download labels" : "Save problem";
  const note = $("#checkNote");
  if (labelling) {
    note.textContent = "Labelling every hold. Tap outlines that aren't holds to unmark them, and use Add hold for any it missed. Volumes count.";
    note.hidden = false;
  } else if (draft.needsStartFinish && !draft.refined) {
    note.textContent = `Another ${draft.colorLabel || ""} line may share these holds. Mark the start, then the finish, and Commit will keep the holds between them.`;
    note.hidden = false;
  } else if (!draft.refined) {
    note.hidden = true;
  }

  const styles = $("#wallStyle");
  styles.replaceChildren();
  for (const style of WALL_STYLES) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip";
    chip.setAttribute("role", "radio");
    chip.setAttribute("aria-checked", String(draft.wallStyle === style.toLowerCase()));
    chip.textContent = style;
    chip.addEventListener("click", () =>
      mutate((target) => (target.wallStyle = style.toLowerCase()), { op: "set_wall_style", value: style.toLowerCase() }),
    );
    styles.append(chip);
  }

  const list = $("#holdList");
  list.replaceChildren();
  const ordered = [...selected].map((id) => byId.get(id)).filter(Boolean).sort((a, b) => a.center.y - b.center.y);
  ordered.forEach((hold, index) => {
    const item = document.createElement("li");
    const label = document.createElement("span");
    const extras = [hold.is_volume ? "volume" : null, hold.source === "manual" ? "added by you" : null, uncertain.has(hold.id) ? "uncertain" : null].filter(Boolean);
    label.textContent = `Hold ${index + 1} · ${positionLabel(hold.center)}${extras.length ? ` · ${extras.join(", ")}` : ""}`;
    const button = (text, pressed, aria, action) => {
      const element = document.createElement("button");
      element.type = "button";
      element.textContent = text;
      element.setAttribute("aria-label", aria);
      if (pressed !== null) element.setAttribute("aria-pressed", String(pressed));
      element.addEventListener("click", action);
      return element;
    };
    item.append(label);
    if (!labelling) {
      item.append(
        button("S", draft.startIds.includes(hold.id), `Start hold ${index + 1}`, () => setEndpoint(hold.id, "start")),
        button("F", draft.finishIds.includes(hold.id), `Finish hold ${index + 1}`, () => setEndpoint(hold.id, "finish")),
      );
    }
    item.append(button("✕", null, `Remove hold ${index + 1}`, () => toggleMembership(hold.id)));
    list.append(item);
  });
  updateInspector();
}

// ---------- save, project, projects
let projectPhotoUrl = null;

function confirmedFromDraft(draft) {
  return {
    source_problem_id: draft.sourceProblemId,
    hold_ids: [...draft.holdIds],
    start_hold_ids: [...draft.startIds],
    finish_hold_ids: [...draft.finishIds],
    manual_holds: draft.manualHolds,
    wall_style: draft.wallStyle,
  };
}

async function makeThumbnail(url, boxes) {
  const image = await loadImage(url);
  const box = unionBox(boxes, 0.03);
  const sx = box.x * image.naturalWidth;
  const sy = box.y * image.naturalHeight;
  const sw = box.width * image.naturalWidth;
  const sh = box.height * image.naturalHeight;
  const scale = 192 / Math.max(sw, sh);
  const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(sw * scale), height: Math.round(sh * scale) });
  canvas.getContext("2d").drawImage(image, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82));
}

/** Every hold marked on the photo, for `python -m vision.evaluate --photos`. Coordinates are whole-photo fractions. */
function labelsDocument(analysis, draft, photoName) {
  const holds = holdMap([...analysis.holds, ...draft.manualHolds]);
  const detected = new Set(analysis.holds.map((hold) => hold.id));
  return {
    description: `Every hold on ${photoName}${analysis.region ? " inside the framed area" : ""}, marked by hand in the Commit PC prototype. Complete: anything not listed is not a hold.`,
    photo: photoName,
    complete: true,
    image_size: { width: analysis.image.width, height: analysis.image.height },
    coordinate_space: "normalized",
    region: analysis.region || null,
    labelled_from: {
      model: analysis.model?.id ?? null,
      detected: analysis.holds.length,
      unmarked: analysis.holds.filter((hold) => !draft.holdIds.includes(hold.id)).length,
      added: draft.holdIds.filter((id) => !detected.has(id)).length,
      labelled_at: new Date().toISOString(),
    },
    holds: draft.holdIds.map((id) => {
      const { bbox, is_volume, polygon } = holds.get(id);
      return {
        id,
        bbox: [bbox.x, bbox.y, bbox.x + bbox.width, bbox.y + bbox.height],
        is_volume: Boolean(is_volume),
        ...(polygon ? { polygon } : {}),
      };
    }),
    problems: [],
  };
}

function downloadLabels() {
  const { analysis, draft, photo } = state;
  download(`${stem(photo.name)}.reference.json`, `${JSON.stringify(labelsDocument(analysis, draft, photo.name), null, 2)}\n`);
  toast(`Labels saved. Put the file next to ${photo.name} in vision/photos/`);
}

async function saveDraft() {
  const draft = state.draft;
  if (draft.labelling) {
    downloadLabels();
    return;
  }
  if (!draft.holdIds.length) {
    toast("Select at least one hold first");
    return;
  }
  const now = new Date().toISOString();
  const existing = state.project;
  const holds = holdMap([...state.analysis.holds, ...draft.manualHolds]);
  const record = {
    format: "commit.saved-problem",
    format_version: 1,
    id: existing?.id || newId(),
    name: existing?.name || draft.name,
    status: existing?.status || "trying",
    color_label: draft.colorLabel,
    created_at: existing?.created_at || now,
    updated_at: now,
    photo: { name: state.photo.name, width: state.analysis.image.width, height: state.analysis.image.height, synthetic: state.photo.synthetic },
    photo_blob: state.photo.blob,
    thumbnail_blob: await makeThumbnail(state.photo.url, draft.holdIds.map((id) => holds.get(id).bbox)),
    analysis: state.analysis,
    confirmed: confirmedFromDraft(draft),
    edits: draft.edits,
  };
  try {
    await saveProject(record);
  } catch (error) {
    toast(`Could not save: ${error.message}`);
    return;
  }
  openProject(record);
  toast("Saved on this computer");
}

function projectHolds(record) {
  return [...record.analysis.holds, ...record.confirmed.manual_holds];
}

function projectLine(record) {
  const parts = [capitalise(record.color_label || "Custom"), record.confirmed.wall_style ? capitalise(record.confirmed.wall_style) : null, plural(record.confirmed.hold_ids.length, "hold")];
  return parts.filter(Boolean).join(" · ");
}

function openProject(record) {
  state.project = record;
  if (projectPhotoUrl && state.photo?.url !== projectPhotoUrl) URL.revokeObjectURL(projectPhotoUrl);
  projectPhotoUrl = URL.createObjectURL(record.photo_blob);
  projectView.setPhoto(projectPhotoUrl, record.photo.width, record.photo.height, `Wall photo for ${record.name}`);
  $("#projectSampleTag").hidden = !record.photo.synthetic;
  $("#projectName").value = record.name;
  $("#projectLine").textContent = projectLine(record);
  for (const button of document.querySelectorAll("#statusControl button")) {
    button.setAttribute("aria-checked", String(button.dataset.status === record.status));
  }
  renderProject();
  show("project");
  const holds = holdMap(projectHolds(record));
  focusView(projectView, record.confirmed.hold_ids.map((id) => holds.get(id)?.bbox), { pad: 0.25, maxZoom: 4 });
}

function renderProject() {
  const record = state.project;
  const selected = new Set(record.confirmed.hold_ids);
  projectView.setScene({
    holds: projectHolds(record),
    focusIds: selected,
    strongIds: selected,
    badges: [
      ...record.confirmed.start_hold_ids.map((holdId) => ({ holdId, text: "S" })),
      ...record.confirmed.finish_hold_ids.map((holdId) => ({ holdId, text: "F", offset: record.confirmed.start_hold_ids.includes(holdId) ? 1 : 0 })),
    ],
    showIds: state.view.showIds,
    hittableIds: selected,
  });
}

async function updateProject(changes) {
  Object.assign(state.project, changes, { updated_at: new Date().toISOString() });
  await saveProject(state.project);
  $("#projectLine").textContent = projectLine(state.project);
}

function editProject() {
  const record = state.project;
  state.photo = { blob: record.photo_blob, url: projectPhotoUrl, name: record.photo.name, width: record.photo.width, height: record.photo.height, synthetic: record.photo.synthetic };
  state.analysis = record.analysis;
  const confirmed = record.confirmed;
  openCheck(null, {
    sourceProblemId: confirmed.source_problem_id,
    name: record.name,
    colorLabel: record.color_label,
    holdIds: [...confirmed.hold_ids],
    startIds: [...confirmed.start_hold_ids],
    finishIds: [...confirmed.finish_hold_ids],
    manualHolds: [...confirmed.manual_holds],
    wallStyle: confirmed.wall_style,
    edits: [...record.edits],
    refined: true,
    needsStartFinish: false,
  });
}

// ---------- beta: one move at a time (DESIGN.md "Beta"), only after the climber asks
const beta = { input: null, guessed: [], plans: [], index: 0, step: 0, progress: 1, frame: 0, timer: null };

function openBeta() {
  const record = state.project;
  const holds = holdMap(projectHolds(record));
  const confirmed = record.confirmed.hold_ids.map((id) => holds.get(id)).filter(Boolean);
  const base = { holds: confirmed, imageWidth: record.photo.width, imageHeight: record.photo.height, wallStyle: record.confirmed.wall_style };
  const guess = guessEndpoints(base);
  const startIds = record.confirmed.start_hold_ids.length ? record.confirmed.start_hold_ids : guess.startIds;
  const finishIds = record.confirmed.finish_hold_ids.length ? record.confirmed.finish_hold_ids : guess.finishIds;
  beta.guessed = [!record.confirmed.start_hold_ids.length && "start", !record.confirmed.finish_hold_ids.length && "finish"].filter(Boolean);
  beta.input = { ...base, startIds, finishIds };
  beta.plans = [planBeta(beta.input)];
  beta.index = 0;
  beta.step = 0;
  beta.progress = 1;
  betaView.setPhoto(projectPhotoUrl, record.photo.width, record.photo.height, `Wall photo for ${record.name}`);
  show("beta");
  focusView(betaView, confirmed.map((hold) => hold.bbox), { pad: 0.25, maxZoom: 4 });
  renderBeta(false);
}

function currentPlan() {
  return beta.plans[beta.index];
}

function renderBeta(animate) {
  const plan = currentPlan();
  const record = state.project;
  const confirmedIds = new Set(record.confirmed.hold_ids);
  $("#betaTag").textContent = beta.plans.length > 1 ? `Suggested beta · option ${beta.index + 1}` : "Suggested beta";
  $("#betaControls").hidden = !plan.ok;
  $("#betaAnother").hidden = !plan.ok;
  $("#betaEdit").hidden = plan.ok;
  const cue = $("#betaCue");
  if (!plan.ok) {
    $("#betaKicker").textContent = "Suggested beta";
    $("#betaTitle").textContent = "No suggestion yet";
    $("#betaText").textContent = plan.reason;
    cue.hidden = true;
    betaView.setScene({ holds: projectHolds(record), focusIds: confirmedIds, strongIds: confirmedIds, showIds: state.view.showIds });
    updateInspector();
    return;
  }
  const total = plan.steps.length - 1;
  const step = plan.steps[beta.step];
  $("#betaKicker").textContent = "A guess from hold positions. Test it and keep what works.";
  $("#betaTitle").textContent = beta.step === 0 ? "Start position" : `Move ${beta.step} of ${total}`;
  $("#betaText").textContent = `${step.text} ${step.purpose}`;
  let cueText = step.cue;
  if (beta.step === 0 && beta.guessed.length) {
    cueText = `No ${beta.guessed.join(" or ")} marked, so Commit guessed ${beta.guessed.length > 1 ? "them" : "it"}. Edit holds to set ${beta.guessed.length > 1 ? "them" : "it"}.`;
  }
  cue.textContent = cueText || "";
  cue.hidden = !cueText;
  $("#betaPrev").disabled = beta.step === 0;
  $("#betaNext").disabled = beta.step === total;
  $("#betaNext").textContent = beta.step === 0 ? "First move" : "Next";

  beta.progress = animate && step.limb && !reducedMotion() ? 0 : 1;
  betaView.setScene({
    holds: projectHolds(record),
    focusIds: confirmedIds,
    faintIds: confirmedIds,
    strongIds: step.to ? new Set([step.to]) : new Set(),
    showIds: state.view.showIds,
    hittableIds: confirmedIds,
    decorate: (context) => drawBetaStep(context, plan, beta.step, beta.progress),
  });
  cancelAnimationFrame(beta.frame);
  if (beta.progress < 1) {
    const started = performance.now();
    const tick = (now) => {
      const t = Math.min(1, (now - started) / 650);
      beta.progress = 1 - (1 - t) ** 3; // ease out
      betaView.render();
      if (t < 1) beta.frame = requestAnimationFrame(tick);
    };
    beta.frame = requestAnimationFrame(tick);
  }
  updateInspector();
}

/**
 * Contact markers for all four limbs, plus the arrow and pink numbered badge for this move.
 * Markers sit just off the hold, hands above and feet below, so the hold itself stays visible.
 */
function drawBetaStep({ overlay, svg, px, width, height, byId }, plan, index, progress) {
  const step = plan.steps[index];
  const previous = index > 0 ? plan.steps[index - 1].state : null;
  const radius = { hand: 12 * px, foot: 10.5 * px };
  const direction = { LH: [-0.72, -0.69], RH: [0.72, -0.69], LF: [-0.72, 0.69], RF: [0.72, 0.69] };
  const spot = (limb, id, extra = 0) => {
    const hold = byId.get(id);
    if (!hold) return null;
    const half = Math.max(hold.bbox.width * width, hold.bbox.height * height) / 2;
    const r = limb[1] === "H" ? radius.hand : radius.foot;
    const distance = half * 0.8 + r * 0.55 + extra;
    const [dx, dy] = direction[limb];
    return { x: hold.center.x * width + dx * distance, y: hold.center.y * height + dy * distance };
  };
  const textStyle = (colour) => `fill: ${colour}`; // inline style: the stylesheet sets text fill to white

  const moving = step.limb;
  const target = moving ? spot(moving, step.to) : null;
  const from = moving && previous && previous[moving] != null ? spot(moving, previous[moving]) : null;

  if (moving && target && from) {
    const dx = target.x - from.x;
    const dy = target.y - from.y;
    const length = Math.hypot(dx, dy) || 1;
    const ux = dx / length;
    const uy = dy / length;
    const startGap = radius.hand * 1.1;
    const endGap = radius.hand * 1.6;
    if (length > startGap + endGap + 6 * px) {
      const x1 = from.x + ux * startGap;
      const y1 = from.y + uy * startGap;
      const reach = startGap + (length - startGap - endGap) * Math.max(0.15, progress);
      const x2 = from.x + ux * reach;
      const y2 = from.y + uy * reach;
      const head = 9 * px;
      const tip = { x: x2 + ux * head, y: y2 + uy * head };
      const left = { x: x2 - uy * head * 0.75, y: y2 + ux * head * 0.75 };
      const right = { x: x2 + uy * head * 0.75, y: y2 - ux * head * 0.75 };
      const headPoints = [tip, left, right].map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
      overlay.append(
        svg("line", { x1, y1, x2, y2, stroke: "#000", "stroke-width": 7 * px, "stroke-linecap": "round" }),
        svg("polygon", { points: headPoints, fill: "#000", stroke: "#000", "stroke-width": 4 * px, "stroke-linejoin": "round" }),
        svg("line", { x1, y1, x2, y2, stroke: "#fff", "stroke-width": 3.5 * px, "stroke-linecap": "round" }),
        svg("polygon", { points: headPoints, fill: "#fff" }),
      );
    }
  }

  const drawMarker = (limb, point, active) => {
    const hand = limb[1] === "H";
    const r = hand ? radius.hand : radius.foot;
    const fill = active ? "#dd2773" : hand ? "#fff" : "#000";
    const text = active || !hand ? "#fff" : "#000";
    overlay.append(
      svg("circle", { cx: point.x, cy: point.y, r: r + 2.5 * px, fill: active ? "#000" : hand ? "#000" : "#fff" }),
      svg("circle", { cx: point.x, cy: point.y, r: r + 1 * px, fill: active ? "#fff" : fill }),
      svg("circle", { cx: point.x, cy: point.y, r, fill }),
    );
    const label = svg("text", {
      x: point.x,
      y: point.y,
      "font-size": 9.5 * px,
      "text-anchor": "middle",
      "dominant-baseline": "central",
      class: "marker-label",
      style: textStyle(text),
    });
    label.textContent = limb;
    overlay.append(label);
  };

  for (const limb of LIMBS) {
    const id = step.state[limb];
    if (limb === moving || id == null) continue;
    const point = spot(limb, id);
    if (point) drawMarker(limb, point, false);
  }
  if (moving && target) {
    const point = from ? { x: from.x + (target.x - from.x) * progress, y: from.y + (target.y - from.y) * progress } : target;
    drawMarker(moving, point, true);
    // Pink numbered badge beyond the moving marker, away from the hold, so it never covers the grip.
    const out = spot(moving, step.to, radius.hand * 2.3);
    const badge = { x: clamp(out.x, 14 * px, width - 14 * px), y: clamp(out.y, 14 * px, height - 14 * px) };
    overlay.append(
      svg("circle", { cx: badge.x, cy: badge.y, r: 12.5 * px, fill: "#000" }),
      svg("circle", { cx: badge.x, cy: badge.y, r: 11 * px, fill: "#fff" }),
      svg("circle", { cx: badge.x, cy: badge.y, r: 9.5 * px, fill: "#dd2773" }),
    );
    const number = svg("text", {
      x: badge.x,
      y: badge.y,
      "font-size": 11.5 * px,
      "text-anchor": "middle",
      "dominant-baseline": "central",
      style: textStyle("#fff"),
    });
    number.textContent = String(index);
    overlay.append(number);
  }
}

function betaGo(step) {
  const plan = currentPlan();
  if (!plan?.ok) return;
  const total = plan.steps.length - 1;
  const next = clamp(step, 0, total);
  if (next === beta.step) return;
  const forward = next === beta.step + 1;
  beta.step = next;
  renderBeta(forward);
}

function stopBetaPlayback() {
  clearInterval(beta.timer);
  beta.timer = null;
  $("#betaPlay").setAttribute("aria-pressed", "false");
  $("#betaPlay").setAttribute("aria-label", "Play the moves");
}

function toggleBetaPlayback() {
  if (beta.timer) {
    stopBetaPlayback();
    return;
  }
  const plan = currentPlan();
  if (!plan?.ok) return;
  if (beta.step >= plan.steps.length - 1) {
    beta.step = 0;
    renderBeta(false);
  }
  $("#betaPlay").setAttribute("aria-pressed", "true");
  $("#betaPlay").setAttribute("aria-label", "Pause");
  const advance = () => {
    const total = currentPlan().steps.length - 1;
    if (beta.step >= total) {
      stopBetaPlayback();
      return;
    }
    betaGo(beta.step + 1);
  };
  advance();
  beta.timer = setInterval(advance, reducedMotion() ? 2600 : 1700);
}

function anotherBetaOption() {
  stopBetaPlayback();
  const next = planBeta(beta.input, { avoid: beta.plans });
  const duplicate = beta.plans.findIndex((plan) => samePlan(plan, next));
  if (!next.ok || duplicate >= 0) {
    if (beta.plans.length > 1) {
      beta.index = (beta.index + 1) % beta.plans.length;
      beta.step = 0;
      renderBeta(false);
      toast(`No more options. Showing option ${beta.index + 1}.`);
    } else {
      toast("No other sensible option found for these holds");
    }
    return;
  }
  beta.plans.push(next);
  beta.index = beta.plans.length - 1;
  beta.step = 0;
  renderBeta(false);
}

function referenceDocument(analysis, confirmed, name) {
  const holds = holdMap([...analysis.holds, ...confirmed.manual_holds]);
  return {
    description: `Reference marks for "${name}" from the Commit PC prototype. Only this problem is marked, so use corrections per problem, not hold precision.`,
    image_size: { width: analysis.image.width, height: analysis.image.height },
    coordinate_space: "normalized",
    holds: confirmed.hold_ids.map((id) => {
      const { bbox, is_volume } = holds.get(id);
      return { id, bbox: [bbox.x, bbox.y, bbox.x + bbox.width, bbox.y + bbox.height], is_volume: Boolean(is_volume) };
    }),
    problems: [{ id: stem(name).toLowerCase(), hold_ids: [...confirmed.hold_ids] }],
  };
}

function exportProject() {
  const record = state.project;
  const { photo_blob, thumbnail_blob, ...data } = record;
  data.reference = referenceDocument(record.analysis, record.confirmed, record.name);
  download(`${stem(record.name)}.problem.json`, `${JSON.stringify(data, null, 2)}\n`);
}

const thumbnailUrls = [];
async function openProjects() {
  thumbnailUrls.splice(0).forEach((url) => URL.revokeObjectURL(url));
  const records = await listProjects();
  const list = $("#projectList");
  list.replaceChildren();
  for (const record of records) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    const image = document.createElement("img");
    image.alt = "";
    if (record.thumbnail_blob) {
      const url = URL.createObjectURL(record.thumbnail_blob);
      thumbnailUrls.push(url);
      image.src = url;
    }
    const text = document.createElement("span");
    const name = Object.assign(document.createElement("span"), { className: "name", textContent: record.name });
    const date = new Date(record.updated_at).toLocaleDateString(undefined, { day: "numeric", month: "short" });
    const sent = record.status === "sent";
    const status = Object.assign(document.createElement("span"), {
      className: sent ? "status sent" : "status",
      textContent: sent ? "Sent" : "Trying",
    });
    const meta = Object.assign(document.createElement("span"), { className: "meta" });
    meta.append(status, `${projectLine(record)} · ${date}${record.photo.synthetic ? " · sample" : ""}`);
    text.append(name, meta);
    button.append(image, text);
    button.addEventListener("click", () => openProject(record));
    item.append(button);
    list.append(item);
  }
  $("#projectsEmpty").hidden = records.length > 0;
  show("projects");
}

// ---------- inspector
function updateInspector() {
  const onProject = current === "project" || current === "beta";
  const analysis = onProject ? state.project?.analysis : state.analysis;
  const stats = $("#stats");
  stats.replaceChildren();
  const add = (term, value) => {
    stats.append(Object.assign(document.createElement("dt"), { textContent: term }), Object.assign(document.createElement("dd"), { textContent: value }));
  };
  if (analysis) {
    const photoName = onProject ? state.project.photo.name : state.photo?.name;
    const multi = analysis.problems.filter((problem) => problem.hold_ids.length >= 2);
    add("Photo", `${photoName} · ${analysis.image.width}×${analysis.image.height}`);
    const region = analysis.region;
    add("Analysed", region ? `framed area ${Math.round(region.width * 100)}% × ${Math.round(region.height * 100)}% of the photo` : "whole photo");
    add("Model", `${analysis.model.id} ${analysis.model.version} (${analysis.model.kind})`);
    add("Holds", `${analysis.holds.length} (${analysis.holds.filter((hold) => hold.is_volume).length} volumes)`);
    add("Proposals", `${multi.length} with 2+ holds, ${analysis.problems.length - multi.length} lone`);
    add("Need start/finish", String(analysis.problems.filter((problem) => problem.needs_start_finish).length));
    const timings = Object.entries(analysis.timings_ms || {}).map(([key, value]) => `${key} ${Math.round(value)}`);
    if (state.roundTripMs && !onProject) timings.push(`round trip ${Math.round(state.roundTripMs)}`);
    add("Time (ms)", timings.join(" · ") || "—");
  } else {
    add("Photo", state.photo ? state.photo.name : "—");
  }
  const warnings = $("#warnings");
  warnings.replaceChildren();
  for (const text of [...(analysis?.warnings || []), ...state.clientWarnings]) {
    warnings.append(Object.assign(document.createElement("li"), { textContent: text }));
  }

  let record = null;
  if (state.inspect && analysis) {
    const pool = state.inspect.type === "problem" ? analysis.problems : [...analysis.holds, ...(state.draft?.manualHolds || []), ...(state.project?.confirmed.manual_holds || [])];
    record = pool.find((item) => item.id === state.inspect.id) || null;
  }
  if (!record && current === "beta" && currentPlan()) {
    const plan = currentPlan();
    record = plan.ok ? { option: beta.index + 1, step: plan.steps[beta.step], notes: plan.notes } : { reason: plan.reason };
  }
  $("#inspectJson").textContent = record ? JSON.stringify(record, null, 2) : "—";
  $("#downloadAnalysis").disabled = !analysis;
  $("#downloadAnnotated").disabled = !analysis || onProject;
  $("#downloadReference").disabled = !(onProject ? state.project : state.draft?.holdIds.length);
  $("#labelButton").disabled = !(state.analysis && state.photo && (current === "pick" || current === "check"));
  $("#rerunButton").disabled = !state.photo;
}

async function downloadAnnotated() {
  const { analysis, photo } = state;
  const image = await loadImage(photo.url);
  const factor = Math.min(1, 2400 / Math.max(analysis.image.width, analysis.image.height));
  const width = Math.round(analysis.image.width * factor);
  const height = Math.round(analysis.image.height * factor);
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0, width, height);
  const scale = Math.max(width, height) / 1200;
  const holds = holdMap(analysis.holds);
  proposals().forEach((problem, index) => {
    const rgb = problem.color_rgb.reduce((a, b) => a + b, 0) < 180 ? "#fff" : `rgb(${problem.color_rgb.join(",")})`;
    for (const id of problem.hold_ids) {
      const points = holdOutline(holds.get(id), width, height);
      context.beginPath();
      points.forEach(([x, y], i) => (i ? context.lineTo(x, y) : context.moveTo(x, y)));
      context.closePath();
      context.lineJoin = "round";
      context.setLineDash([]);
      context.strokeStyle = "#000";
      context.lineWidth = 5 * scale;
      context.stroke();
      context.setLineDash(problem.ambiguous_hold_ids.includes(id) ? [6 * scale, 5 * scale] : []);
      context.strokeStyle = rgb;
      context.lineWidth = 2.5 * scale;
      context.stroke();
    }
    const top = problem.hold_ids.map((id) => holds.get(id)).sort((a, b) => a.bbox.y - b.bbox.y)[0];
    const cx = top.bbox.x * width;
    const cy = Math.max(16 * scale, top.bbox.y * height - 14 * scale);
    context.setLineDash([]);
    context.fillStyle = rgb;
    context.beginPath();
    context.arc(cx, cy, 13 * scale, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = "#000";
    context.beginPath();
    context.arc(cx, cy, 11 * scale, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = "#fff";
    context.font = `700 ${12 * scale}px Geist, sans-serif`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(String(index + 1), cx, cy);
  });
  canvas.toBlob((blob) => download(`${stem(photo.name)}.annotated.png`, blob), "image/png");
}

async function initInspector() {
  const select = $("#detectorSelect");
  try {
    const health = await fetchHealth();
    if (health.default_detector) state.settings.detector = health.default_detector;
    for (const detector of health.detectors) {
      const option = Object.assign(document.createElement("option"), { value: detector.id, textContent: detector.label });
      if (!detector.available) {
        option.disabled = true;
        option.textContent += " (unavailable)";
        option.title = detector.reason || "";
      }
      select.append(option);
    }
  } catch {
    select.append(Object.assign(document.createElement("option"), { value: "classical", textContent: "Built-in colour detector" }));
    $("#bootErrorReason").textContent =
      "The page loaded, but the analysis server isn't answering. It may be an older demo server, or it was stopped.";
    $("#bootError").hidden = false;
  }
  select.value = state.settings.detector;
  select.addEventListener("change", () => {
    state.settings.detector = select.value;
    if (select.value === "recorded" && !state.settings.detectionsText) toast("Now choose a detections JSON file");
  });
  $("#sensitivitySelect").addEventListener("change", (event) => (state.settings.sensitivity = event.target.value));
  $("#detectionsInput").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    try {
      JSON.parse(text);
    } catch {
      toast("That file is not valid JSON");
      return;
    }
    state.settings.detectionsText = text;
    state.settings.detector = "recorded";
    select.value = "recorded";
    toast(state.photo ? "Detections loaded. Re-run to use them." : "Detections loaded. Now choose the matching photo.");
  });
  $("#rerunButton").addEventListener("click", runAnalysis);
  $("#showIds").addEventListener("change", (event) => {
    state.view.showIds = event.target.checked;
    rerender();
  });
  $("#showAll").addEventListener("change", (event) => {
    state.view.showAll = event.target.checked;
    rerender();
  });
  $("#downloadAnalysis").addEventListener("click", () => {
    const onProject = current === "project" || current === "beta";
    const analysis = onProject ? state.project.analysis : state.analysis;
    const name = onProject ? state.project.photo.name : state.photo.name;
    download(`${stem(name)}.analysis.json`, `${JSON.stringify(analysis, null, 2)}\n`);
  });
  $("#downloadAnnotated").addEventListener("click", downloadAnnotated);
  $("#labelButton").addEventListener("click", () => {
    if (!state.analysis || !state.photo) return;
    openCheck(null, labelDraft(state.analysis));
  });
  $("#downloadReference").addEventListener("click", () => {
    if (current === "check" && state.draft?.labelling) {
      downloadLabels();
      return;
    }
    const record = current === "project" || current === "beta" ? state.project : null;
    const analysis = record ? record.analysis : state.analysis;
    const confirmed = record ? record.confirmed : confirmedFromDraft(state.draft);
    const name = record ? record.name : state.draft.name;
    download(`${stem(name)}.reference.json`, `${JSON.stringify(referenceDocument(analysis, confirmed, name), null, 2)}\n`);
  });
}

function rerender() {
  if (current === "pick") renderPick();
  if (current === "check") renderCheck();
  if (current === "project") renderProject();
  if (current === "beta") renderBeta(false);
}

// ---------- wiring
const photoInput = $("#photoInput");
for (const id of ["#shutterButton", "#photosButton"]) $(id).addEventListener("click", () => photoInput.click());
photoInput.addEventListener("change", () => {
  choosePhoto(photoInput.files?.[0]);
  photoInput.value = "";
});
$("#sampleButton").addEventListener("click", async () => {
  try {
    const blob = await fetchSample();
    choosePhoto(new File([blob], "synthetic-wall.png", { type: "image/png" }), { synthetic: true, name: "Synthetic sample wall" });
  } catch (error) {
    toast(error.message);
  }
});
const viewfinder = $("#viewfinder");
viewfinder.addEventListener("dragover", (event) => {
  event.preventDefault();
  viewfinder.classList.add("dragging");
});
viewfinder.addEventListener("dragleave", () => viewfinder.classList.remove("dragging"));
viewfinder.addEventListener("drop", (event) => {
  event.preventDefault();
  viewfinder.classList.remove("dragging");
  choosePhoto(event.dataTransfer.files?.[0]);
});
$("#cancelAnalysis").addEventListener("click", cancelAnalysis);
$("#analyseFrame").addEventListener("click", () => analyseFrame(false));
$("#frameWhole").addEventListener("click", () => analyseFrame(true));
$("#frameCancel").addEventListener("click", resetScan);
viewfinder.addEventListener("pointerdown", (event) => {
  if (!state.framing || event.button > 0) return;
  event.preventDefault();
  const handle = event.target.closest(".frame-handle");
  const point = framePoint(event);
  const frame = state.frame;
  if (handle) frameGesture = { kind: "corner", corner: handle.dataset.corner };
  else if (event.target.closest("#frameBox")) frameGesture = { kind: "move", start: point, frame: { ...frame } };
  else frameGesture = { kind: "draw", start: point };
  viewfinder.setPointerCapture(event.pointerId);
});
viewfinder.addEventListener("pointermove", (event) => {
  if (!frameGesture) return;
  const point = framePoint(event);
  if (frameGesture.kind === "corner") moveCorner(frameGesture.corner, clamp(point.x, 0, 1), clamp(point.y, 0, 1));
  if (frameGesture.kind === "move") {
    const { frame, start } = frameGesture;
    const x = clamp(frame.x + point.x - start.x, 0, 1 - frame.width);
    const y = clamp(frame.y + point.y - start.y, 0, 1 - frame.height);
    state.frame = { ...frame, x, y };
    layoutFrame();
  }
  if (frameGesture.kind === "draw") {
    const { start } = frameGesture;
    if (Math.hypot(point.x - start.x, point.y - start.y) > 0.02) setFrame(start.x, start.y, point.x, point.y);
  }
});
for (const type of ["pointerup", "pointercancel"]) viewfinder.addEventListener(type, () => (frameGesture = null));
for (const handle of document.querySelectorAll(".frame-handle")) {
  handle.addEventListener("keydown", (event) => {
    const steps = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (!steps[event.key]) return;
    event.preventDefault();
    const amount = event.shiftKey ? 0.05 : 0.01;
    const { x, y, width, height } = state.frame;
    const corner = handle.dataset.corner;
    const cx = corner.includes("l") ? x : x + width;
    const cy = corner.includes("t") ? y : y + height;
    moveCorner(corner, clamp(cx + steps[event.key][0] * amount, 0, 1), clamp(cy + steps[event.key][1] * amount, 0, 1));
  });
}
new ResizeObserver(() => layoutFrame()).observe(viewfinder);
$("#retryAnalysis").addEventListener("click", runAnalysis);
for (const id of ["#progressManual", "#stallManual", "#pickManual"]) $(id).addEventListener("click", markManually);
$("#projectsButton").addEventListener("click", openProjects);

$("#pickBack").addEventListener("click", () => {
  if (state.photo && !state.photo.synthetic) startFraming(); // adjust the frame and analyse again
  else resetScan();
});
$("#checkHoldsButton").addEventListener("click", () => {
  const problem = state.analysis.problems.find((item) => item.id === state.selectedProblemId);
  if (problem) openCheck(problem);
});

$("#checkBack").addEventListener("click", () => {
  if (state.project) openProject(state.project);
  else if (state.analysis?.problems.length) openPick();
  else show("scan");
});
$("#undoButton").addEventListener("click", undo);
$("#addHoldButton").addEventListener("click", () => setMode(state.mode === "add" ? "holds" : "add"));
for (const button of document.querySelectorAll("#screen-check .segmented button")) {
  button.addEventListener("click", () => setMode(button.dataset.mode));
}
$("#sheetHandle").addEventListener("click", () => {
  const sheet = $("#checkSheet");
  const expanded = sheet.classList.toggle("expanded");
  $("#sheetHandle").setAttribute("aria-expanded", String(expanded));
});
$("#saveButton").addEventListener("click", saveDraft);

$("#projectBack").addEventListener("click", openProjects);
$("#projectsBack").addEventListener("click", () => show("scan"));
$("#projectName").addEventListener("change", (event) => {
  const name = event.target.value.trim();
  if (name) updateProject({ name });
  else event.target.value = state.project.name;
});
for (const button of document.querySelectorAll("#statusControl button")) {
  button.addEventListener("click", async () => {
    await updateProject({ status: button.dataset.status });
    for (const other of document.querySelectorAll("#statusControl button")) other.setAttribute("aria-checked", String(other === button));
  });
}
$("#editHoldsButton").addEventListener("click", editProject);
$("#showBetaButton").addEventListener("click", openBeta);
$("#betaPrev").addEventListener("click", () => {
  stopBetaPlayback();
  betaGo(beta.step - 1);
});
$("#betaNext").addEventListener("click", () => {
  stopBetaPlayback();
  betaGo(beta.step + 1);
});
$("#betaPlay").addEventListener("click", toggleBetaPlayback);
$("#betaAnother").addEventListener("click", anotherBetaOption);
$("#betaEdit").addEventListener("click", editProject);
for (const id of ["#betaHide", "#betaBack"]) $(id).addEventListener("click", () => openProject(state.project));
$("#exportProjectButton").addEventListener("click", exportProject);
$("#deleteProjectButton").addEventListener("click", async () => {
  if (!confirm(`Delete "${state.project.name}" and its photo from this computer?`)) return;
  await deleteProject(state.project.id);
  state.project = null;
  openProjects();
});

document.addEventListener("keydown", (event) => {
  if (current === "beta" && !event.target.closest("input, select, textarea")) {
    if (event.key === "ArrowRight") betaGo(beta.step + 1);
    if (event.key === "ArrowLeft") betaGo(beta.step - 1);
    if (event.key === " " && !event.target.closest("button")) {
      event.preventDefault();
      toggleBetaPlayback();
    }
    return;
  }
  if (current !== "check") return;
  if (event.key === "Escape" && state.mode === "add") setMode("holds");
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && !event.target.closest("input")) {
    event.preventDefault();
    undo();
  }
});

window.commitReady = true;
initInspector();
updateInspector();
