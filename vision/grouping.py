"""Propose problems from coloured holds.

1. Cluster chromatic holds by measured hue, saturation and value (not by
   colour-name buckets, so a route near the orange/yellow boundary stays
   together). Neutral holds cluster by white/grey/black.
2. Inside each colour cluster, build a minimum spanning tree over hold
   positions and cut unusually long edges. One colour can therefore yield
   several problems; nothing assumes one colour equals one problem.
3. Attach volumes to every nearby problem and mark them shared when more
   than one problem touches them.
4. Flag what a photo alone cannot settle: same-colour problems close
   together, clusters that probably contain several problems, overlapping
   holds, single holds and grey holds. Flagged problems ask the climber
   for start and finish before trusting the membership.

All confidences here are heuristics about grouping, kept separate from
detection scores.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

import numpy as np

from vision.color import circular_mean, hue_distance


@dataclass(frozen=True)
class GroupingParams:
    hue_link: float = 9.0
    saturation_link: float = 80.0
    value_link: float = 110.0
    max_hue_span: float = 26.0
    min_cut: float = 0.07
    max_cut: float = 0.25
    cut_factor: float = 2.2
    volume_gap: float = 0.05
    overlap_iou: float = 0.12


def _box_iou(first: list[float], second: list[float]) -> float:
    overlap_w = max(0.0, min(first[2], second[2]) - max(first[0], second[0]))
    overlap_h = max(0.0, min(first[3], second[3]) - max(first[1], second[1]))
    intersection = overlap_w * overlap_h
    union = (first[2] - first[0]) * (first[3] - first[1]) + (second[2] - second[0]) * (second[3] - second[1]) - intersection
    return intersection / union if union > 0 else 0.0


def _box_gap(first: list[float], second: list[float]) -> float:
    dx = max(0.0, max(first[0], second[0]) - min(first[2], second[2]))
    dy = max(0.0, max(first[1], second[1]) - min(first[3], second[3]))
    return math.hypot(dx, dy)


def _find(parent: list[int], item: int) -> int:
    while parent[item] != item:
        parent[item] = parent[parent[item]]
        item = parent[item]
    return item


def _union(parent: list[int], first: int, second: int) -> None:
    root_first, root_second = _find(parent, first), _find(parent, second)
    if root_first != root_second:
        parent[max(root_first, root_second)] = min(root_first, root_second)


def _groups(parent: list[int], members: list[int]) -> list[list[int]]:
    result: dict[int, list[int]] = {}
    for index, member in enumerate(members):
        result.setdefault(_find(parent, index), []).append(member)
    return sorted(result.values(), key=lambda group: min(group))


def _split_by_hue_span(members: list[int], holds: list[dict[str, Any]], max_span: float) -> list[list[int]]:
    if len(members) < 2:
        return [members]
    hues = np.array([holds[index]["color"]["hsv"][0] for index in members])
    mean, _ = circular_mean(hues)
    offsets = ((hues - mean + 90) % 180) - 90
    order = np.argsort(offsets)
    sorted_offsets = offsets[order]
    if sorted_offsets[-1] - sorted_offsets[0] <= max_span:
        return [members]
    gaps = np.diff(sorted_offsets)
    cut = int(np.argmax(gaps)) + 1
    first = [members[i] for i in order[:cut]]
    second = [members[i] for i in order[cut:]]
    return _split_by_hue_span(first, holds, max_span) + _split_by_hue_span(second, holds, max_span)


def color_clusters(holds: list[dict[str, Any]], params: GroupingParams) -> list[list[int]]:
    """Indices of non-volume holds grouped by similar measured colour."""
    chromatic = [i for i, hold in enumerate(holds) if not hold["is_volume"] and not hold["color"]["neutral"]]
    neutral = [i for i, hold in enumerate(holds) if not hold["is_volume"] and hold["color"]["neutral"]]
    clusters: list[list[int]] = []

    parent = list(range(len(chromatic)))
    for a in range(len(chromatic)):
        hue_a, sat_a, val_a = holds[chromatic[a]]["color"]["hsv"]
        for b in range(a + 1, len(chromatic)):
            hue_b, sat_b, val_b = holds[chromatic[b]]["color"]["hsv"]
            if (
                hue_distance(hue_a, hue_b) <= params.hue_link
                and abs(sat_a - sat_b) <= params.saturation_link
                and abs(val_a - val_b) <= params.value_link
            ):
                _union(parent, a, b)
    for group in _groups(parent, chromatic):
        clusters.extend(_split_by_hue_span(group, holds, params.max_hue_span))

    by_label: dict[str, list[int]] = {}
    for index in neutral:
        by_label.setdefault(holds[index]["color"]["label"], []).append(index)
    clusters.extend(by_label[label] for label in sorted(by_label))
    return clusters


def _spatial_split(
    members: list[int], holds: list[dict[str, Any]], diagonal: float, params: GroupingParams
) -> tuple[list[list[int]], float, list[float]]:
    """Cut long edges of the colour cluster's minimum spanning tree."""
    if len(members) == 1:
        return [members], params.max_cut, []
    count = len(members)
    centres = np.array([holds[i]["_center"] for i in members]) / diagonal
    radii = np.array([holds[i]["_radius"] for i in members]) / diagonal
    distance = np.linalg.norm(centres[:, None, :] - centres[None, :, :], axis=2)
    distance = np.maximum(0.0, distance - 0.5 * (radii[:, None] + radii[None, :]))

    in_tree = [False] * count
    best = [math.inf] * count
    link = [-1] * count
    best[0] = 0.0
    edges: list[tuple[float, int, int]] = []
    for _ in range(count):
        current = min((i for i in range(count) if not in_tree[i]), key=lambda i: best[i])
        in_tree[current] = True
        if link[current] >= 0:
            edges.append((float(distance[current, link[current]]), current, link[current]))
        for other in range(count):
            if not in_tree[other] and distance[current, other] < best[other]:
                best[other] = float(distance[current, other])
                link[other] = current

    lengths = [edge[0] for edge in edges]
    cut = float(np.clip(params.cut_factor * float(np.median(lengths)), params.min_cut, params.max_cut))
    parent = list(range(count))
    kept_lengths = []
    for length, first, second in edges:
        if length <= cut:
            _union(parent, first, second)
            kept_lengths.append(length)
    groups = _groups(parent, list(range(count)))
    return [[members[i] for i in group] for group in groups], cut, kept_lengths


def _position_label(x: float) -> str:
    if x < 1 / 3:
        return "left"
    if x > 2 / 3:
        return "right"
    return "centre"


def propose_problems(
    holds: list[dict[str, Any]],
    width: int,
    height: int,
    params: GroupingParams | None = None,
    region: dict[str, float] | None = None,
) -> list[dict[str, Any]]:
    """Return proposed problems. ``holds`` need ``_center``, ``_radius`` and ``_pixel_bbox``.

    With a ``region`` (the climber's frame) distances scale with the framed area and names such
    as "left" or "upper" describe positions within the frame, which is what the climber sees.
    """
    params = params or GroupingParams()
    frame = region or {"x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0}
    diagonal = math.hypot(width * frame["width"], height * frame["height"])

    def in_frame(x: float, y: float) -> tuple[float, float]:
        return (x - frame["x"]) / frame["width"], (y - frame["y"]) / frame["height"]

    drafts: list[dict[str, Any]] = []

    for cluster_index, cluster in enumerate(color_clusters(holds, params)):
        groups, cut, _ = _spatial_split(cluster, holds, diagonal, params)
        for group in groups:
            members = sorted(group, key=lambda i: holds[i]["_source_index"])
            spacing: list[float] = []
            if len(members) > 1:
                _, _, spacing = _spatial_split(members, holds, diagonal, GroupingParams(min_cut=1, max_cut=1))
            drafts.append(
                {
                    "members": members,
                    "cluster": cluster_index,
                    "cut": cut,
                    "spacing": spacing,
                    "flags": set(),
                    "ambiguous": set(),
                    "shared": set(),
                    "volumes": [],
                }
            )

    # Same-colour problems that sit close together may be one problem split in two, or two that interleave.
    for a, first in enumerate(drafts):
        for second in drafts[a + 1 :]:
            if first["cluster"] != second["cluster"]:
                continue
            closest = None
            for i in first["members"]:
                for j in second["members"]:
                    gap = _box_gap(holds[i]["_pixel_bbox"], holds[j]["_pixel_bbox"]) / diagonal
                    if closest is None or gap < closest[0]:
                        closest = (gap, i, j)
            if closest and closest[0] <= 1.5 * first["cut"]:
                for draft in (first, second):
                    draft["flags"].add("same_color_nearby")
                first["ambiguous"].add(closest[1])
                second["ambiguous"].add(closest[2])

    # Overlapping holds in different proposals: only those holds are uncertain.
    for a, first in enumerate(drafts):
        for second in drafts[a + 1 :]:
            for i in first["members"]:
                for j in second["members"]:
                    if _box_iou(holds[i]["_pixel_bbox"], holds[j]["_pixel_bbox"]) >= params.overlap_iou:
                        first["ambiguous"].add(i)
                        second["ambiguous"].add(j)
                        first["flags"].add("overlaps_other_problem")
                        second["flags"].add("overlaps_other_problem")

    multi = [draft for draft in drafts if len(draft["members"]) >= 2]
    for volume_index, volume in enumerate(holds):
        if not volume["is_volume"]:
            continue
        nearby = [
            draft
            for draft in multi
            if any(
                _box_gap(volume["_pixel_bbox"], holds[i]["_pixel_bbox"]) / diagonal <= params.volume_gap
                for i in draft["members"]
            )
        ]
        for draft in nearby:
            draft["volumes"].append(volume_index)
            if len(nearby) > 1:
                draft["shared"].add(volume_index)
                draft["ambiguous"].add(volume_index)
                draft["flags"].add("shared_volume")

    problems: list[dict[str, Any]] = []
    for draft in drafts:
        members = draft["members"]
        colours = [holds[i]["color"] for i in members]
        centres = np.array([holds[i]["_center"] for i in members])
        boxes = np.array([holds[i]["_pixel_bbox"] for i in members + draft["volumes"]])
        x1, y1 = float(boxes[:, 0].min()), float(boxes[:, 1].min())
        x2, y2 = float(boxes[:, 2].max()), float(boxes[:, 3].max())
        neutral = colours[0]["neutral"]
        labels = [colour["label"] for colour in colours]
        label = max(sorted(set(labels)), key=labels.count)
        flags = draft["flags"]
        if len(members) == 1:
            flags.add("single_hold")
        if neutral:
            flags.add("neutral_color")
        if len(members) >= 14 or ((x2 - x1) / width > 0.45 and len(members) >= 6):
            flags.add("possibly_merged")

        colour_confidence = float(np.mean([colour["confidence"] for colour in colours]))
        if neutral:
            hue_consistency = 0.6
        else:
            hues = np.array([colour["hsv"][0] for colour in colours])
            mean, _ = circular_mean(hues)
            span = max(hue_distance(h, mean) for h in hues) * 2
            hue_consistency = 1 - min(1.0, span / params.max_hue_span)
        if draft["spacing"]:
            spatial = 1 - min(1.0, float(np.median(draft["spacing"])) / draft["cut"])
        else:
            spatial = 0.0
        size_factor = {1: 0.3, 2: 0.6, 3: 0.8}.get(len(members), 1.0)
        confidence = (0.35 * colour_confidence + 0.25 * hue_consistency + 0.4 * spatial) * size_factor
        for flag in ("same_color_nearby", "possibly_merged", "overlaps_other_problem"):
            if flag in flags:
                confidence *= 0.8
        if neutral:
            confidence *= 0.75

        problems.append(
            {
                "color_label": label,
                "color_rgb": [int(v) for v in np.median(np.array([c["rgb"] for c in colours]), axis=0)],
                "hold_ids": [holds[i]["id"] for i in members] + [holds[i]["id"] for i in draft["volumes"]],
                "ambiguous_hold_ids": sorted(holds[i]["id"] for i in draft["ambiguous"]),
                "shared_hold_ids": sorted(holds[i]["id"] for i in draft["shared"]),
                "confidence_grouping": round(max(0.0, min(1.0, confidence)), 3),
                "flags": sorted(flags),
                "needs_start_finish": bool(flags & {"same_color_nearby", "possibly_merged", "overlaps_other_problem"}),
                "bbox": {
                    "x": round(x1 / width, 6),
                    "y": round(y1 / height, 6),
                    "width": round((x2 - x1) / width, 6),
                    "height": round((y2 - y1) / height, 6),
                },
                "position_label": _position_label(in_frame(float(centres[:, 0].mean()) / width, 0)[0]),
                "_centre": in_frame(float(centres[:, 0].mean()) / width, float(centres[:, 1].mean()) / height),
                "_member_count": len(members),
            }
        )

    problems.sort(key=lambda p: (p["_member_count"] < 2, p["_centre"][0], p["_centre"][1]))
    names: dict[tuple[str, str], list[dict[str, Any]]] = {}
    for problem in problems:
        names.setdefault((problem["color_label"], problem["position_label"]), []).append(problem)
    for (label, position), same in names.items():
        base = f"{label.capitalize()} · {position}"
        if len(same) == 1:
            same[0]["display_name"] = base
            continue
        for number, problem in enumerate(sorted(same, key=lambda p: (p["_centre"][1], p["_centre"][0])), start=1):
            vertical = "upper" if problem["_centre"][1] < 0.5 else "lower"
            problem["display_name"] = f"{base} {number}" if len(same) > 2 else f"{base}, {vertical}"
        if len({p["display_name"] for p in same}) < len(same):
            for number, problem in enumerate(same, start=1):
                problem["display_name"] = f"{base} {number}"

    result = []
    for index, problem in enumerate(problems, start=1):
        problem.pop("_centre")
        problem.pop("_member_count")
        result.append({"id": f"problem-{index:03d}", "display_name": problem.pop("display_name"), **problem})
    return result


def _segment_distance(point: np.ndarray, start: np.ndarray, end: np.ndarray) -> float:
    direction = end - start
    length = float(np.dot(direction, direction))
    t = 0.0 if length == 0 else float(np.clip(np.dot(point - start, direction) / length, 0, 1))
    return float(np.linalg.norm(point - (start + t * direction)))


def refine_with_endpoints(
    analysis: dict[str, Any], problem_id: str, start_ids: list[str], finish_ids: list[str]
) -> dict[str, Any]:
    """Narrow a proposal to holds along the path between climber-confirmed start and finish holds.

    Candidates are the proposal's holds plus every hold whose colour label matches it. A minimum
    spanning tree over those candidates gives a path from each start to each finish; holds within a
    corridor around that path are kept. The result is a suggestion for the climber to review.
    """
    problem = next((p for p in analysis.get("problems", []) if p["id"] == problem_id), None)
    if problem is None:
        raise ValueError(f"unknown problem {problem_id}")
    holds = {hold["id"]: hold for hold in analysis.get("holds", [])}
    for hold_id in [*start_ids, *finish_ids]:
        if hold_id not in holds:
            raise ValueError(f"unknown hold {hold_id}")
    if not start_ids or not finish_ids:
        raise ValueError("mark at least one start hold and one finish hold")
    aspect = analysis["image"]["width"] / analysis["image"]["height"]
    scale = np.array([aspect, 1.0]) / math.hypot(aspect, 1.0)

    candidates = [
        hold_id
        for hold_id, hold in holds.items()
        if not hold["is_volume"]
        and (hold_id in problem["hold_ids"] or hold["color"]["label"] == problem["color_label"])
    ]
    for hold_id in [*start_ids, *finish_ids]:
        if hold_id not in candidates:
            candidates.append(hold_id)
    index = {hold_id: i for i, hold_id in enumerate(candidates)}
    points = np.array([[holds[h]["center"]["x"], holds[h]["center"]["y"]] for h in candidates]) * scale
    count = len(candidates)

    in_tree, best, link = [False] * count, [math.inf] * count, [-1] * count
    neighbours: dict[int, list[tuple[int, float]]] = {i: [] for i in range(count)}
    best[0] = 0.0
    for _ in range(count):
        current = min((i for i in range(count) if not in_tree[i]), key=lambda i: best[i])
        in_tree[current] = True
        if link[current] >= 0:
            length = float(np.linalg.norm(points[current] - points[link[current]]))
            neighbours[current].append((link[current], length))
            neighbours[link[current]].append((current, length))
        for other in range(count):
            distance = float(np.linalg.norm(points[current] - points[other]))
            if not in_tree[other] and distance < best[other]:
                best[other], link[other] = distance, current

    def tree_path(source: int, target: int) -> list[int]:
        previous = {source: -1}
        frontier = [source]
        while frontier:
            node = frontier.pop()
            for neighbour, _ in neighbours[node]:
                if neighbour not in previous:
                    previous[neighbour] = node
                    frontier.append(neighbour)
        path, node = [], target
        while node != -1:
            path.append(node)
            node = previous[node]
        return path[::-1]

    paths = [tree_path(index[s], index[f]) for s in start_ids for f in finish_ids]
    path_nodes = sorted({node for path in paths for node in path})
    edge_lengths = [
        float(np.linalg.norm(points[a] - points[b])) for path in paths for a, b in zip(path, path[1:])
    ]
    corridor = max(0.05, 0.9 * float(np.median(edge_lengths))) if edge_lengths else 0.08
    kept = set(path_nodes)
    for node in range(count):
        for path in paths:
            segments = list(zip(path, path[1:])) or [(path[0], path[0])]
            if any(_segment_distance(points[node], points[a], points[b]) <= corridor for a, b in segments):
                kept.add(node)
                break
    hold_ids = [candidates[i] for i in sorted(kept, key=lambda i: (holds[candidates[i]]["center"]["y"], i))]
    shared = [h for h in problem["shared_hold_ids"]]
    return {
        "problem_id": problem_id,
        "hold_ids": hold_ids + [h for h in shared if h not in hold_ids],
        "path_hold_ids": [candidates[i] for i in path_nodes],
        "corridor": round(corridor, 4),
    }
