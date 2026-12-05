// The Mission map (Leaflet + OSM tiles). Only vector layers and div icons, so route and boat
// are still drawn when the tiles cannot load.
// Plan view: a map click adds a point only while a tool is on. Markers: click selects, drag
// moves, right-click opens a menu. Live view: the route on the boat, progress, boat, track.

import L from "leaflet";
import { ARM_ARMED, type LatLon } from "../../api/protocol";
import { insideFence } from "../../route/checks";
import { edit, movePoint, pointAt, pointName, routeOnBoat, sameRef, sequence, sequenceRefs, type Plan, type PointRef } from "../../route/model";
import { isLive } from "../../state/stale";
import type { MissionView } from "../../state/rules";
import type { AppState } from "../../state/store";
import { h, s } from "../../ui/dom";
import { fmtLatLon, openMenu, openPositionForm, closeMenu, type MenuItem } from "../../ui/menu";
import type { Editor, Tool } from "./editor";
import { PlaceSearch } from "./search";
import { wheelZoom } from "./wheelzoom";

// Before there is a plan or a boat: Sønderborg (the simulator's home).
const DEFAULT_CENTER: LatLon = [54.911, 9.785];
const DEFAULT_ZOOM = 15;
const LONG_PRESS_MS = 500; // a press this long was an attempt to drag, not a click

const ROUTE_COLOUR = "#1F2A33";
const FENCE_COLOUR = "#D6336C";
const AREA_COLOUR = "#9C00FF";
const TRACK_COLOUR = "#9C00FF";

export const TOOLS: { tool: Tool; label: string; key: string; hint: string }[] = [
  { tool: "start", label: "START", key: "S", hint: "Click the map to place Start" },
  { tool: "end", label: "END", key: "E", hint: "Click the map to place End" },
  { tool: "route", label: "ROUTE", key: "R", hint: "Click the map to add waypoints" },
  { tool: "area", label: "AREA", key: "A", hint: "Click the map to outline the area to cover" },
  { tool: "fence", label: "GEOFENCE", key: "G", hint: "Click the map to add geofence corners" },
];

// Button icons (24 × 24): curved arrows for undo / redo, corners for fit, the boat.
const UNDO_PATH = "M9 15 L4 10 L9 5 M4 10 H14 A5.5 5.5 0 0 1 14 21 H10";
const REDO_PATH = "M15 15 L20 10 L15 5 M20 10 H10 A5.5 5.5 0 0 0 10 21 H14";
const FIT_PATH = "M4 9 V4 H9 M15 4 H20 V9 M20 15 V20 H15 M9 20 H4 V15";
const BOAT_PATH = "M12 3 L18 20 L12 16 L6 20 Z";

function arrow(d: string): SVGSVGElement {
  return s("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" }, s("path", { d }));
}

function icon(cls: string, text: string, size: number): L.DivIcon {
  return L.divIcon({ className: "", html: `<div class="mk ${cls}">${text}</div>`, iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
}

const boatIcon = L.divIcon({
  className: "",
  iconSize: [34, 34],
  iconAnchor: [17, 17],
  html: '<div class="mk mk-boat"><svg viewBox="-17 -17 34 34"><g class="rot"><path class="hull" d="M0,-15 L9,11 L0,6 L-9,11 Z" stroke="#000" stroke-width="2" stroke-linejoin="round"/></g></svg></div>',
});

const fenceStyle: L.PolylineOptions = { color: FENCE_COLOUR, weight: 2, dashArray: "8 6", fillColor: FENCE_COLOUR, fillOpacity: 0.05, interactive: false };
const areaStyle: L.PolylineOptions = { color: AREA_COLOUR, weight: 2, dashArray: "3 5", fillColor: AREA_COLOUR, fillOpacity: 0.1, interactive: false };

function copy(p: LatLon): void {
  void navigator.clipboard?.writeText(fmtLatLon(p)).catch(() => undefined);
}

export class MissionMap {
  readonly map: L.Map;
  private view: MissionView = "plan";
  private planLayer = L.layerGroup();
  private liveLayer = L.layerGroup();
  private routeLine: L.Polyline | null = null; // updated while dragging
  private fencePoly: L.Polygon | null = null;
  private areaPoly: L.Polygon | null = null;
  private handles = L.layerGroup(); // insert diamonds, hidden while dragging
  private track = L.polyline([], { color: TRACK_COLOUR, weight: 3, opacity: 0.9, interactive: false });
  private boat = L.marker(DEFAULT_CENTER, { icon: boatIcon, interactive: false, keyboard: false, zIndexOffset: 1000 });
  private boatShown = false;
  private boatButton!: HTMLAnchorElement;
  private liveKey = "";
  private centredOnBoat = false;
  private tilesFailing = false;
  private pressedAt = 0;
  private offlineChip: HTMLElement;
  private toolstrip = h("div", { class: "toolstrip" });
  private hint = h("div", { class: "map-chip hint" });
  private legend: HTMLElement;

  constructor(private container: HTMLElement, private editor: Editor) {
    this.map = L.map(container, { zoomControl: false, attributionControl: true, scrollWheelZoom: false, zoomSnap: 0.25 }).setView(DEFAULT_CENTER, DEFAULT_ZOOM);
    wheelZoom(this.map);
    const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(this.map);
    tiles.on("tileerror", () => this.setTilesFailing(true));
    tiles.on("tileload", () => this.setTilesFailing(false));

    L.control.zoom({ position: "topright" }).addTo(this.map);
    this.addButtons();
    L.control.scale({ imperial: false, position: "bottomright" }).addTo(this.map);
    this.map.attributionControl.setPrefix(false);

    this.planLayer.addTo(this.map);
    this.liveLayer.addTo(this.map);
    this.track.addTo(this.map);

    this.map.on("mousedown", () => (this.pressedAt = Date.now()));
    this.map.on("click", (e: L.LeafletMouseEvent) => this.clickMap([e.latlng.lat, e.latlng.lng]));
    this.map.on("contextmenu", (e: L.LeafletMouseEvent) => this.mapMenu([e.latlng.lat, e.latlng.lng], e.originalEvent));
    this.map.on("movestart zoomstart", () => closeMenu());

    // App overlays on the map (not Leaflet controls).
    const search = new PlaceSearch(this.map);
    this.legend = h("div", { class: "map-chip" },
      h("span", { class: "legend" }, h("i", { style: "border-top-style: dotted; border-color: #C9D1D9" }), "route on boat"),
      h("span", { class: "legend" }, h("i", { style: `border-color: ${TRACK_COLOUR}` }), "track"),
      h("span", { class: "legend" }, h("i", { style: `border-top-style: dashed; border-color: ${FENCE_COLOUR}` }), "geofence"));
    this.offlineChip = h("div", { class: "map-chip", hidden: true }, "Map tiles not loading (offline?) – route and boat are still drawn");
    const top = h("div", { class: "map-overlay top" }, h("div", { class: "row wrap" }, this.toolstrip, search.el), this.hint, this.offlineChip);
    const bottom = h("div", { class: "map-overlay bottom" }, this.legend);
    for (const el of [top, bottom]) {
      L.DomEvent.disableClickPropagation(el);
      L.DomEvent.disableScrollPropagation(el);
      container.append(el);
    }
    new ResizeObserver(() => this.map.invalidateSize()).observe(container);
  }

  private setTilesFailing(failing: boolean): void {
    if (failing === this.tilesFailing) return;
    this.tilesFailing = failing;
    this.offlineChip.hidden = !failing;
  }

  /** Fit and centre-on-boat, under the zoom buttons. */
  private addButtons(): void {
    const button = (path: string, title: string, run: () => void) => {
      const a = h("a", { href: "#", class: "icon", title, role: "button", "aria-label": title }, arrow(path));
      a.addEventListener("click", (e) => {
        e.preventDefault();
        if (!a.classList.contains("leaflet-disabled")) run();
      });
      return a;
    };
    const Buttons = L.Control.extend({
      onAdd: () => {
        this.boatButton = button(BOAT_PATH, "Centre on the boat", () => this.map.setView(this.boat.getLatLng(), Math.max(this.map.getZoom(), 16)));
        this.boatButton.classList.add("leaflet-disabled");
        const bar = h("div", { class: "leaflet-bar" }, button(FIT_PATH, "Show the whole route", () => this.fit()), this.boatButton);
        L.DomEvent.disableClickPropagation(bar);
        return bar;
      },
    });
    new Buttons({ position: "topright" }).addTo(this.map);
  }

  setView(view: MissionView): void {
    this.view = view;
    this.liveKey = "";
    this.legend.parentElement!.hidden = view !== "live";
    this.toolstrip.hidden = view !== "plan";
    closeMenu();
    this.renderPlan();
  }

  /** Fit the map to the route, geofence, area and boat. */
  fit(): void {
    const p = this.editor.plan;
    const pts: LatLon[] = [...sequence(p), ...p.fence, ...p.area];
    if (this.boatShown) {
      const b = this.boat.getLatLng();
      pts.push([b.lat, b.lng]);
    }
    if (pts.length === 1) this.map.setView(pts[0], 17);
    else if (pts.length > 1) this.map.fitBounds(L.latLngBounds(pts), { padding: [40, 40], maxZoom: 18 });
  }

  // ---------------------------------------------------------------- Plan view

  private clickMap(p: LatLon): void {
    const e = this.editor;
    if (this.view !== "plan") return;
    if (!e.tool) {
      e.select(null); // a click on empty map clears the selection
      return;
    }
    if (Date.now() - this.pressedAt > LONG_PRESS_MS) return;
    this.addPoint(e.tool, p);
  }

  private addPoint(tool: Tool, p: LatLon): void {
    const e = this.editor;
    if (tool === "start") {
      e.change(edit.setStart(e.plan, p));
      if (!e.plan.end) e.setTool("end");
    } else if (tool === "end") {
      e.change(edit.setEnd(e.plan, p));
      e.setTool(null);
    } else if (tool === "route") e.change(edit.addWaypoint(e.plan, p));
    else if (tool === "area") e.change(edit.addAreaCorner(e.plan, p));
    else e.change(edit.addCorner(e.plan, p));
  }

  private renderToolstrip(): void {
    const e = this.editor;
    this.toolstrip.replaceChildren(
      ...TOOLS.map((t) => h("button", { type: "button", class: t.tool === e.tool ? "on" : "", title: `${t.hint} (${t.key}, Esc to stop)`, onclick: () => e.setTool(e.tool === t.tool ? null : t.tool) }, t.label)),
      h("span", { class: "sep" }),
      h("button", { type: "button", class: "icon", title: "Undo (Ctrl+Z)", "aria-label": "Undo", disabled: !e.canUndo, onclick: () => e.undo() }, arrow(UNDO_PATH)),
      h("button", { type: "button", class: "icon", title: "Redo (Ctrl+Y)", "aria-label": "Redo", disabled: !e.canRedo, onclick: () => e.redo() }, arrow(REDO_PATH)));
    const tool = TOOLS.find((t) => t.tool === e.tool);
    this.hint.textContent = tool ? `${tool.hint} · Esc to stop` : "";
    this.hint.hidden = !tool || this.view !== "plan";
    this.container.classList.toggle("tool-on", !!tool && this.view === "plan");
  }

  /** Rebuild the plan's layers (after every edit or selection; cheap at these sizes). */
  renderPlan(): void {
    this.planLayer.clearLayers();
    this.handles = L.layerGroup();
    this.routeLine = this.fencePoly = this.areaPoly = null;
    this.renderToolstrip();
    if (this.view !== "plan") return;

    const e = this.editor;
    const plan = e.plan;
    if (plan.area.length >= 2) this.areaPoly = L.polygon(plan.area, areaStyle).addTo(this.planLayer);
    if (plan.fence.length >= 2) this.fencePoly = L.polygon(plan.fence, fenceStyle).addTo(this.planLayer);
    this.routeLine = L.polyline(sequence(plan), { color: ROUTE_COLOUR, weight: 3, interactive: false }).addTo(this.planLayer);
    this.handles.addTo(this.planLayer);

    // Insert diamonds on the lines the active tool edits.
    const seq = sequence(plan);
    const offset = plan.start ? 1 : 0;
    if (e.tool === "route") {
      for (let i = 1; i < seq.length; i++) this.insertHandle(seq[i - 1], seq[i], "leg", (p) => edit.insertWaypoint(e.plan, i - offset, p));
    } else if (e.tool === "fence") {
      this.ringHandles(plan.fence, "", (k, p) => edit.insertCorner(e.plan, k, p));
    } else if (e.tool === "area") {
      this.ringHandles(plan.area, "area", (k, p) => edit.insertAreaCorner(e.plan, k, p));
    }

    plan.area.forEach((c, i) => this.point({ kind: "area", i }, c, "mk-area", "", 12, 400));
    plan.fence.forEach((c, i) => this.point({ kind: "corner", i }, c, "mk-corner", "", 14, 500));
    const inside = insideFence(plan);
    sequenceRefs(plan).forEach((ref, k) => {
      const out = inside[k] === false ? " bad" : "";
      if (ref.kind === "wp") this.point(ref, seq[k], `mk-wp${out}`, String(ref.i + 1), 26, 600);
      else if (ref.kind === "end") this.point(ref, seq[k], `mk-end${out}`, "E", 32, 700);
      else this.point(ref, seq[k], `mk-start${out}`, "S", 32, 800);
    });
  }

  private ringHandles(ring: LatLon[], cls: string, insert: (k: number, p: LatLon) => Plan): void {
    const n = ring.length;
    if (n < 2) return;
    for (let k = 0; k < (n >= 3 ? n : 1); k++) this.insertHandle(ring[k], ring[(k + 1) % n], cls, (p) => insert(k + 1, p));
  }

  private point(ref: PointRef, at: LatLon, cls: string, text: string, size: number, z: number): void {
    const e = this.editor;
    const selected = sameRef(ref, e.selected);
    const m = L.marker(at, {
      icon: icon(`${cls}${selected ? " sel" : ""}`, text, size),
      draggable: true,
      keyboard: false,
      zIndexOffset: z + (selected ? 1000 : 0),
      title: pointName(ref),
      bubblingMouseEvents: false,
    });
    m.on("dragstart", () => {
      closeMenu();
      this.planLayer.removeLayer(this.handles);
    });
    m.on("drag", () => {
      const ll = m.getLatLng();
      this.preview(movePoint(e.plan, ref, [ll.lat, ll.lng]));
    });
    m.on("dragend", () => {
      const ll = m.getLatLng();
      e.change(movePoint(e.plan, ref, [ll.lat, ll.lng]));
      e.select(ref);
    });
    m.on("click", () => e.select(sameRef(ref, e.selected) ? null : ref));
    m.on("contextmenu", (ev: L.LeafletMouseEvent) => {
      L.DomEvent.stop(ev.originalEvent);
      e.select(ref);
      this.pointMenu(ref, ev.originalEvent);
    });
    m.addTo(this.planLayer);
  }

  private insertHandle(a: LatLon, b: LatLon, cls: string, insert: (p: LatLon) => Plan): void {
    const mid: LatLon = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const m = L.marker(mid, { icon: icon(`mk-mid ${cls}`.trim(), "", 10), draggable: true, keyboard: false, zIndexOffset: 100, title: "Click or drag to insert a point", bubblingMouseEvents: false });
    m.on("click", () => this.editor.change(insert(mid)));
    m.on("dragend", () => {
      const ll = m.getLatLng();
      this.editor.change(insert([ll.lat, ll.lng]));
    });
    m.addTo(this.handles);
  }

  /** While dragging only the lines move; markers are rebuilt on dragend. */
  private preview(plan: Plan): void {
    this.routeLine?.setLatLngs(sequence(plan));
    this.fencePoly?.setLatLngs(plan.fence);
    this.areaPoly?.setLatLngs(plan.area);
  }

  // ---------------------------------------------------------------- right-click menus

  private pointMenu(ref: PointRef, ev: MouseEvent): void {
    const e = this.editor;
    const p = pointAt(e.plan, ref);
    if (!p) return;
    const items: (MenuItem | null)[] = [
      { label: "Edit position…", run: () => openPositionForm(ev.clientX, ev.clientY, pointName(ref), p, (q) => e.change(movePoint(e.plan, ref, q))) },
      { label: "Copy coordinates", run: () => copy(p) },
    ];
    if (ref.kind === "start" || ref.kind === "wp") {
      const index = ref.kind === "start" ? 0 : ref.i + 1; // the new waypoint's index
      const seq = sequence(e.plan);
      const next = seq[seq.indexOf(p) + 1];
      items.push({
        label: "Insert waypoint after",
        disabled: !next,
        run: () => e.change(edit.insertWaypoint(e.plan, index, [(p[0] + next[0]) / 2, (p[1] + next[1]) / 2])),
      });
    }
    items.push(null, { label: "Delete", key: "Del", run: () => e.remove(ref) });
    openMenu(ev.clientX, ev.clientY, pointName(ref), items);
  }

  private mapMenu(p: LatLon, ev: MouseEvent): void {
    if (this.view !== "plan") return;
    const e = this.editor;
    openMenu(ev.clientX, ev.clientY, fmtLatLon(p), [
      { label: "Add waypoint here", run: () => this.addPoint("route", p) },
      { label: "Set start here", run: () => this.addPoint("start", p) },
      { label: "Set end here", run: () => this.addPoint("end", p) },
      { label: "Add geofence corner here", run: () => this.addPoint("fence", p) },
      null,
      { label: "Copy coordinates", run: () => copy(p) },
      { label: "Stop tool", key: "Esc", disabled: !e.tool, run: () => e.setTool(null) },
    ]);
  }

  // ---------------------------------------------------------------- live layers

  /** Boat, track and (Live view) the route on the boat. On every state change. */
  renderLive(state: AppState, now: number): void {
    const tel = state.tel;
    const live = isLive(state, now);

    if (tel && Number.isFinite(tel.lat) && Number.isFinite(tel.lon)) {
      this.boat.setLatLng([tel.lat, tel.lon]);
      if (!this.boatShown) {
        this.boat.addTo(this.map);
        this.boatShown = true;
        this.boatButton.classList.remove("leaflet-disabled");
      }
      const el = this.boat.getElement();
      el?.querySelector(".rot")?.setAttribute("transform", `rotate(${Math.round(tel.hdg)})`);
      el?.querySelector(".hull")?.setAttribute("fill", !live || !tel.fix ? "#9AA6B2" : tel.arm === ARM_ARMED ? "#FFC933" : "#FFFFFF");
      if (el) el.title = `Boat${live ? "" : " (old position)"}${tel.fix ? "" : " – no GPS fix"}`;
      // Nothing planned yet: show where the boat is (once).
      const p = this.editor.plan;
      if (!this.centredOnBoat && !p.start && !p.end && !p.wp.length) this.map.setView([tel.lat, tel.lon], 17);
      this.centredOnBoat = true;
    }

    // The track belongs to the Live view only.
    const track = this.view === "live" ? state.track : [];
    if (this.track.getLatLngs().length !== track.length) this.track.setLatLngs(track);

    if (this.view !== "live") {
      this.liveLayer.clearLayers();
      return;
    }
    // Rebuilt only when the route or the boat's progress changes.
    const route = routeOnBoat(state.boatRoute, tel ? tel.route : undefined, this.editor.plan);
    const key = `${route?.id ?? "-"}|${route?.wp.length}|${tel?.wp ?? -1}|${tel?.mode ?? ""}`;
    if (key === this.liveKey) return;
    this.liveKey = key;
    this.liveLayer.clearLayers();
    if (!route) return;

    if (route.fence.length >= 3) L.polygon(route.fence, fenceStyle).addTo(this.liveLayer);
    L.polyline([route.start, ...route.wp, route.end], { color: ROUTE_COLOUR, weight: 3, dashArray: "1 8", lineCap: "round", interactive: false }).addTo(this.liveLayer);
    const next = tel?.wp ?? -1; // index into wp + [end]; -1 = not on a mission
    route.wp.forEach((w, i) => {
      const cls = next < 0 ? "" : i < next ? " done" : i === next ? " target" : "";
      L.marker(w, { icon: icon("mk-wp" + cls, String(i + 1), 26), interactive: false, keyboard: false }).addTo(this.liveLayer);
    });
    L.marker(route.end, { icon: icon("mk-end" + (next === route.wp.length ? " target" : ""), "E", 32), interactive: false, keyboard: false }).addTo(this.liveLayer);
    L.marker(route.start, { icon: icon("mk-start", "S", 32), interactive: false, keyboard: false }).addTo(this.liveLayer);
  }
}
