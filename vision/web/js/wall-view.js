// Photo + SVG overlay sharing one coordinate system. The photo is aspect-fit, then the same
// pan/zoom transform moves photo and overlay together; touches are inverted back to image pixels.
import { aspectFit, clamp, hitTest, holdOutline, pointsAttribute } from "./geometry.js";

const SVG = "http://www.w3.org/2000/svg";
let instances = 0;

export function svg(name, attributes = {}) {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  return node;
}

export class WallView {
  constructor(container, handlers = {}) {
    this.container = container;
    this.handlers = handlers;
    this.id = `wall-${++instances}`;
    container.classList.add("wall-viewport");
    container.replaceChildren();
    this.stage = document.createElement("div");
    this.stage.className = "wall-stage";
    this.img = document.createElement("img");
    this.img.draggable = false;
    this.overlay = svg("svg", { preserveAspectRatio: "none", "aria-hidden": "true" });
    this.stage.append(this.img, this.overlay);
    container.append(this.stage);
    this.width = 0;
    this.height = 0;
    this.zoom = 1;
    this.tx = 0;
    this.ty = 0;
    this.fit = null;
    this.scene = { holds: [] };
    this.drawMode = false;
    this.preview = null;
    this.pointers = new Map();
    this.gesture = null;
    this.bindEvents();
    new ResizeObserver(() => this.layout(false)).observe(container);
  }

  setPhoto(url, width, height, alt) {
    this.width = width;
    this.height = height;
    this.img.src = url;
    this.img.alt = alt;
    this.overlay.setAttribute("viewBox", `0 0 ${width} ${height}`);
    this.fit = null; // a hidden screen lays out (and resets) when it becomes visible
    this.layout(true);
  }

  setScene(scene) {
    this.scene = scene;
    this.render();
  }

  setDrawMode(enabled) {
    this.drawMode = enabled;
    this.container.classList.toggle("drawing", enabled);
  }

  resetView() {
    this.layout(true);
  }

  /** Make sure the view has a size (call right after its screen is shown). */
  ensureLayout() {
    if (!this.fit) this.layout(true);
    return Boolean(this.fit);
  }

  /**
   * Zoom so a normalized box fills the view, with `pad` (fraction of the box) around it.
   * The photo never zooms out past "whole photo"; `maxZoom` keeps some context around small boxes.
   */
  zoomTo(box, { pad = 0.15, maxZoom = 4, animate = true } = {}) {
    if (!this.ensureLayout() || !box) return;
    const rect = this.container.getBoundingClientRect();
    const padX = box.width * pad;
    const padY = box.height * pad;
    const x1 = Math.max(0, box.x - padX);
    const y1 = Math.max(0, box.y - padY);
    const x2 = Math.min(1, box.x + box.width + padX);
    const y2 = Math.min(1, box.y + box.height + padY);
    const width = Math.max(1e-3, x2 - x1) * this.fit.width;
    const height = Math.max(1e-3, y2 - y1) * this.fit.height;
    this.zoom = clamp(Math.min(rect.width / width, rect.height / height), 1, maxZoom);
    this.tx = rect.width / 2 - ((x1 + x2) / 2) * this.fit.width * this.zoom;
    this.ty = rect.height / 2 - ((y1 + y2) / 2) * this.fit.height * this.zoom;
    this.clampTranslate();
    if (animate && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      this.stage.classList.add("animating");
      clearTimeout(this.animationTimer);
      this.animationTimer = setTimeout(() => this.stage.classList.remove("animating"), 320);
    }
    this.applyTransform();
    this.render();
  }

  layout(reset) {
    const rect = this.container.getBoundingClientRect();
    if (!this.width || !rect.width || !rect.height) return;
    const previous = this.fit;
    this.fit = aspectFit(rect.width, rect.height, this.width, this.height);
    this.stage.style.width = `${this.fit.width}px`;
    this.stage.style.height = `${this.fit.height}px`;
    if (reset || !previous) {
      this.zoom = 1;
      this.tx = this.fit.left;
      this.ty = this.fit.top;
    }
    this.clampTranslate();
    this.applyTransform();
    this.render();
  }

  clampTranslate() {
    const rect = this.container.getBoundingClientRect();
    const contentWidth = this.fit.width * this.zoom;
    const contentHeight = this.fit.height * this.zoom;
    this.tx = contentWidth <= rect.width ? (rect.width - contentWidth) / 2 : clamp(this.tx, rect.width - contentWidth, 0);
    this.ty = contentHeight <= rect.height ? (rect.height - contentHeight) / 2 : clamp(this.ty, rect.height - contentHeight, 0);
  }

  applyTransform() {
    this.stage.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.zoom})`;
  }

  /** Image pixels per screen pixel, so strokes and badges stay a constant on-screen size. */
  get px() {
    return this.fit ? this.width / (this.fit.width * this.zoom) : 1;
  }

  clientToImage(clientX, clientY) {
    const rect = this.stage.getBoundingClientRect();
    return [((clientX - rect.left) / rect.width) * this.width, ((clientY - rect.top) / rect.height) * this.height];
  }

  zoomAt(clientX, clientY, nextZoom) {
    this.stage.classList.remove("animating");
    const rect = this.container.getBoundingClientRect();
    const zoom = clamp(nextZoom, 1, 8);
    const localX = (clientX - rect.left - this.tx) / this.zoom;
    const localY = (clientY - rect.top - this.ty) / this.zoom;
    this.zoom = zoom;
    this.tx = clientX - rect.left - localX * zoom;
    this.ty = clientY - rect.top - localY * zoom;
    this.clampTranslate();
    this.applyTransform();
    this.render();
  }

  bindEvents() {
    const container = this.container;
    container.addEventListener("pointerdown", (event) => {
      if (!this.fit) return;
      this.stage.classList.remove("animating");
      container.setPointerCapture(event.pointerId);
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (this.pointers.size === 2) {
        clearTimeout(this.longPressTimer);
        const [a, b] = [...this.pointers.values()];
        this.gesture = { pinch: true, distance: Math.hypot(a.x - b.x, a.y - b.y), zoom: this.zoom };
        this.preview = null;
        return;
      }
      this.gesture = {
        startX: event.clientX,
        startY: event.clientY,
        tx: this.tx,
        ty: this.ty,
        start: this.clientToImage(event.clientX, event.clientY),
        moved: false,
        longPressed: false,
      };
      if (!this.drawMode) {
        this.longPressTimer = setTimeout(() => {
          if (!this.gesture || this.gesture.moved || this.gesture.pinch) return;
          this.gesture.longPressed = true;
          const point = this.gesture.start;
          const hit = this.hit(point);
          if (!hit) this.handlers.onLongPress?.({ x: point[0] / this.width, y: point[1] / this.height });
        }, 550);
      }
    });

    container.addEventListener("pointermove", (event) => {
      if (!this.pointers.has(event.pointerId)) return;
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      const gesture = this.gesture;
      if (!gesture) return;
      if (gesture.pinch && this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        const distance = Math.hypot(a.x - b.x, a.y - b.y);
        this.zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, gesture.zoom * (distance / gesture.distance));
        return;
      }
      const dx = event.clientX - gesture.startX;
      const dy = event.clientY - gesture.startY;
      if (!gesture.moved && Math.hypot(dx, dy) > 6) {
        gesture.moved = true;
        clearTimeout(this.longPressTimer);
      }
      if (!gesture.moved) return;
      if (this.drawMode) {
        const [x, y] = this.clientToImage(event.clientX, event.clientY);
        const [sx, sy] = gesture.start;
        this.preview = {
          x: clamp(Math.min(sx, x), 0, this.width),
          y: clamp(Math.min(sy, y), 0, this.height),
          width: Math.abs(x - sx),
          height: Math.abs(y - sy),
        };
        this.render();
      } else if (this.zoom > 1) {
        this.tx = gesture.tx + dx;
        this.ty = gesture.ty + dy;
        this.clampTranslate();
        this.applyTransform();
      }
    });

    const finish = (event) => {
      if (!this.pointers.has(event.pointerId)) return;
      this.pointers.delete(event.pointerId);
      clearTimeout(this.longPressTimer);
      const gesture = this.gesture;
      if (!gesture) return;
      if (gesture.pinch) {
        if (this.pointers.size === 0) this.gesture = null;
        return;
      }
      this.gesture = null;
      if (event.type === "pointercancel") return;
      if (this.drawMode && gesture.moved && this.preview) {
        const box = this.preview;
        this.preview = null;
        this.render();
        if (box.width / this.px >= 8 && box.height / this.px >= 8) {
          this.handlers.onDrawBox?.({
            x: box.x / this.width,
            y: box.y / this.height,
            width: Math.min(box.width, this.width - box.x) / this.width,
            height: Math.min(box.height, this.height - box.y) / this.height,
          });
        }
        return;
      }
      if (gesture.moved || gesture.longPressed) return;
      const point = this.clientToImage(event.clientX, event.clientY);
      if (point[0] < 0 || point[1] < 0 || point[0] > this.width || point[1] > this.height) return;
      const hit = this.drawMode ? null : this.hit(point);
      if (hit) this.handlers.onTapHold?.(hit);
      else this.handlers.onTapBlank?.({ x: point[0] / this.width, y: point[1] / this.height });
    };
    container.addEventListener("pointerup", finish);
    container.addEventListener("pointercancel", finish);
    container.addEventListener(
      "wheel",
      (event) => {
        if (!this.fit) return;
        event.preventDefault();
        this.zoomAt(event.clientX, event.clientY, this.zoom * Math.exp(-event.deltaY * 0.0015));
      },
      { passive: false },
    );
    container.addEventListener("dblclick", () => this.resetView());
  }

  hit(point) {
    const { holds, hittableIds } = this.scene;
    const candidates = hittableIds ? holds.filter((hold) => hittableIds.has(hold.id)) : holds;
    return hitTest(point, candidates, this.width, this.height, 12 * this.px);
  }

  render() {
    const overlay = this.overlay;
    overlay.replaceChildren();
    if (!this.fit || !this.width) return;
    const px = this.px;
    const scene = this.scene;
    const holds = scene.holds || [];
    const focus = scene.focusIds || new Set();
    const strong = scene.strongIds || new Set();
    const faint = scene.faintIds || new Set();
    const dashed = scene.dashedIds || new Set();

    if (focus.size) {
      const defs = svg("defs");
      const mask = svg("mask", { id: this.id, maskUnits: "userSpaceOnUse", x: 0, y: 0, width: this.width, height: this.height });
      mask.append(svg("rect", { x: 0, y: 0, width: this.width, height: this.height, fill: "#fff" }));
      for (const hold of holds) {
        if (!focus.has(hold.id)) continue;
        mask.append(
          svg("polygon", {
            points: pointsAttribute(holdOutline(hold, this.width, this.height)),
            fill: "#000",
            stroke: "#000",
            "stroke-width": 10 * px,
            "stroke-linejoin": "round",
          }),
        );
      }
      defs.append(mask);
      overlay.append(defs, svg("rect", { x: 0, y: 0, width: this.width, height: this.height, fill: "#000", opacity: 0.58, mask: `url(#${this.id})` }));
    }

    const drawOutline = (hold, kind) => {
      const points = pointsAttribute(holdOutline(hold, this.width, this.height));
      const strongStroke = kind === "strong";
      overlay.append(
        svg("polygon", {
          points,
          fill: "none",
          stroke: "#000",
          "stroke-width": (strongStroke ? 5 : 2.6) * px,
          "stroke-linejoin": "round",
          opacity: strongStroke ? 1 : 0.6,
        }),
      );
      const inner = svg("polygon", {
        points,
        fill: "none",
        stroke: "#fff",
        "stroke-width": (strongStroke ? 2.2 : 1.2) * px,
        "stroke-linejoin": "round",
        opacity: strongStroke ? 1 : 0.85,
      });
      if (dashed.has(hold.id)) inner.setAttribute("stroke-dasharray", `${5 * px} ${4 * px}`);
      overlay.append(inner);
    };
    for (const hold of holds) if (faint.has(hold.id) && !strong.has(hold.id)) drawOutline(hold, "faint");
    for (const hold of holds) if (strong.has(hold.id)) drawOutline(hold, "strong");

    if (scene.showIds) {
      for (const hold of holds) {
        if (!strong.has(hold.id) && !faint.has(hold.id)) continue;
        const text = svg("text", {
          x: hold.bbox.x * this.width,
          y: hold.bbox.y * this.height - 3 * px,
          "font-size": 11 * px,
          class: "hold-id",
          "stroke-width": 3 * px,
        });
        text.textContent = hold.id.startsWith("manual-") ? `m${Number(hold.id.slice(7))}` : hold.id.replace(/^hold-0*/, "");
        overlay.append(text);
      }
    }

    const byId = new Map(holds.map((hold) => [hold.id, hold]));
    const radius = 11 * px;
    for (const badge of scene.badges || []) {
      const hold = byId.get(badge.holdId);
      if (!hold) continue;
      const offset = badge.offset || 0;
      const cx = clamp(hold.bbox.x * this.width - radius * 0.4 + offset * radius * 2.3, radius, this.width - radius);
      const cy = clamp(hold.bbox.y * this.height - radius * 0.4, radius, this.height - radius);
      const group = svg("g", { class: "badge" });
      group.append(
        svg("circle", { cx, cy, r: radius + 1.5 * px, fill: "#fff" }),
        svg("circle", { cx, cy, r: radius, fill: "#000" }),
      );
      const label = svg("text", { x: cx, y: cy, "font-size": 12 * px, "text-anchor": "middle", "dominant-baseline": "central" });
      label.textContent = badge.text;
      group.append(label);
      overlay.append(group);
    }

    // Screen-specific drawing (beta arrows, contact markers) on top of the holds.
    scene.decorate?.({ overlay, svg, px, width: this.width, height: this.height, byId });

    if (this.preview) {
      const { x, y, width, height } = this.preview;
      overlay.append(
        svg("rect", { x, y, width, height, fill: "none", stroke: "#000", "stroke-width": 4 * px }),
        svg("rect", { x, y, width, height, fill: "rgba(255,255,255,0.12)", stroke: "#fff", "stroke-width": 2 * px, "stroke-dasharray": `${6 * px} ${4 * px}` }),
      );
    }
  }
}
