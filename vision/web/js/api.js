// Replaceable analysis adapter. The Expo app will expose the same functions backed by
// fixtures, this HTTP API, or an on-device model, so screens never depend on the transport.

function errorMessage(body, status) {
  const detail = body?.detail;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail) && detail.length) return detail.map((item) => item.msg || String(item)).join("; ");
  return `Request failed (${status})`;
}

async function readJson(response) {
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(errorMessage(body, response.status));
    error.status = response.status;
    throw error;
  }
  return body;
}

// Which server-side encoding belongs to which analysis. Kept beside the document, not in it:
// the key is a transport detail, not part of the analysis contract.
const outlineKeys = new WeakMap();

export async function fetchHealth() {
  return readJson(await fetch("/api/health"));
}

export async function fetchSample() {
  const response = await fetch("/api/sample.png");
  if (!response.ok) throw new Error("Could not load the sample wall");
  return response.blob();
}

/** POST /analyse with one photo, optionally a framed region. Resolves to an AnalysisDocument (contracts/analysis.schema.json). */
export async function analysePhoto(blob, filename, { detector, sensitivity, detectionsText, region }, signal) {
  const form = new FormData();
  form.append("image", blob, filename || "photo.jpg");
  form.append("detector", detector);
  form.append("sensitivity", sensitivity);
  if (detector === "recorded") form.append("detections", detectionsText || "");
  if (region) form.append("region", JSON.stringify(region)); // only this part of the photo is analysed
  const response = await fetch("/analyse", { method: "POST", body: form, signal });
  const analysis = await readJson(response);
  const key = response.headers.get("X-Outline-Key");
  if (key) outlineKeys.set(analysis, key);
  return analysis;
}

/** True when a tap on a missed hold can be outlined for this analysis (a recent Segment Anything scan). */
export function canOutline(analysis) {
  return outlineKeys.has(analysis);
}

/**
 * Outline one missed hold from a tap ({ point }) or a dragged box ({ box }), in whole-photo fractions.
 * Resolves to { bbox, polygon, center, area, color, detection_score, is_volume, flags }.
 * Rejects with error.status 422 when nothing hold-like is there, 410 when the server has forgotten the photo.
 */
export async function outlineHold(analysis, { point = null, box = null }) {
  const key = outlineKeys.get(analysis);
  if (!key) throw Object.assign(new Error("Outlining needs a Segment Anything scan of this photo."), { status: 410 });
  return readJson(
    await fetch("/api/outline", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, point, box }),
    }),
  );
}

/** Ask the server to narrow a proposal to the path between confirmed start and finish holds. */
export async function refineProblem(analysis, problemId, startIds, finishIds) {
  return readJson(
    await fetch("/api/refine", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ analysis, problem_id: problemId, start_ids: startIds, finish_ids: finishIds }),
    }),
  );
}
