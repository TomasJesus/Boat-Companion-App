// The Mission map (Leaflet + OpenStreetMap tiles).
//
// Plan view: the plan being edited. Click the map to place a point for the active tool, drag
// markers to move them, click a small diamond to insert a point, right-click to delete.
// Live view: the route that is on the boat (as the backend uploaded it), waypoints done /
// next, the boat and its track.
//
// Everything is drawn with vector layers and div icons, so route, boat and track stay visible
// when the tiles cannot load (no internet at the lake).

import L from "leaflet";
import { ARM_ARMED, type LatLon } from "../../api/protocol";
import { insideFence } from "../../route/checks";
import { edit, routeOnBoat, sequence, type Plan } from "../../route/model";
import { isLive } from "../../state/stale";
import type { MissionView } from "../../state/rules";
import type { AppState } from "../../state/store";
import { h } from "../../ui/dom";
import type { Editor } from "./editor";

// Where the map opens before there is a plan or a boat position: Sønderborg, the project's
// home (the simulator starts there too).
const DEFAULT_CENTER: LatLon = [54.911, 9.785];
const DEFAULT_ZOOM = 15;

const ROUTE_COLOUR = "#1F2A33";
const FENCE_COLOUR = "#D6336C";
const TRACK_COLOUR = "#9C00FF";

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

export class MissionMap {
  readonly map: L.Map;
  private view: MissionView = "plan";
  private planLayer = L.layerGroup();
  private liveLayer = L.layerGroup();
  private routeLine: L.Polyline | null = null; // the plan's line, updated live while dragging
  private fencePoly: L.Polygon | null = null;
  private handles = L.layerGroup(); // insert diamonds, hidden while dragging
  private track = L.polyline([], { color: TRACK_COLOUR, weight: 3, opacity: 0.9, interactive: false });
  private boat = L.marker(DEFAULT_CENTER, { icon: boatIcon, interactive: false, keyboard: false, zIndexOffset: 1000 });
  private boatShown = false;
  private liveKey = "";
  private centredOnBoat = false;
  private tilesFailing = false;
  private offlineChip: HTMLElement;
  private toolstrip: HTMLElement;
  private legend: HTMLElement;

  constructor(container: HTMLElement, private editor: Editor) {
    this.map = L.map(container, { zoomControl: false, attributionControl: true }).setView(DEFAULT_CENTER, DEFAULT_ZOOM);
    const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(this.map);
    tiles.on("tileerror", () => this.setTilesFailing(true));
    tiles.on("tileload", () => this.setTilesFailing(false));

    L.control.zoom({ position: "topright" }).addTo(this.map);
    this.addFitControl();
    L.control.scale({ imperial: false, position: "bottomright" }).addTo(this.map);
    this.map.attributionControl.setPrefix(false);

    this.planLayer.addTo(this.map);
    this.liveLayer.addTo(this.map);
    this.track.addTo(this.map);

    this.map.on("click", (e: L.LeafletMouseEvent) => this.clickMap([e.latlng.lat, e.latlng.lng]));

    // Overlays drawn by the app on top of the map (not Leaflet controls).
    this.toolstrip = h("div", { class: "toolstrip" });
    this.legend = h("div", { class: "map-chip" },
      h("span", { class: "legend" }, h("i", { style: "border-top-style: dotted; border-color: #C9D1D9" }), "route on boat"),
      h("span", { class: "legend" }, h("i", { style: `border-color: ${TRACK_COLOUR}` }), "track"),
      h("span", { class: "legend" }, h("i", { style: `border-top-style: dashed; border-color: ${FENCE_COLOUR}` }), "geofence"));
    this.offlineChip = h("div", { class: "map-chip", hidden: true }, "Map tiles not loading (offline?) – route and boat are still drawn");
    const top = h("div", { class: "map-overlay", style: "top: 8px; left: 8px; flex-direction: column" }, this.toolstrip, this.offlineChip);
    const bottom = h("div", { class: "map-overlay", style: "bottom: 22px; left: 8px" }, this.legend);
    for (const el of [top, bottom]) {
      L.DomEvent.disableClickPropagation(el);
      container.append(el);
    }
    // The map's container changes size when the side panel or the view changes.
    new ResizeObserver(() => this.map.invalidateSize()).observe(container);
  }

  private setTilesFailing(failing: boolean): void {
    if (failing === this.tilesFailing) return;
    this.tilesFailing = failing;
    this.offlineChip.hidden = !failing;
  }

  private addFitControl(): void {
    const Fit = L.Control.extend({
      onAdd: () => {
        const bar = h("div", { class: "leaflet-bar" });
        const a = h("a", { href: "#", class: "fit", title: "Show the whole route", role: "button" }, "FIT");
        a.addEventListener("click", (e) => {
          e.preventDefault();
          this.fit();
        });
        bar.append(a);
        L.DomEvent.disableClickPropagation(bar);
        return bar;
      },
    });
    new Fit({ position: "topright" }).addTo(this.map);
  }

  setView(view: MissionView): void {
    this.view = view;
    this.liveKey = "";
    this.legend.parentElement!.hidden = view !== "live";
    this.toolstrip.hidden = view !== "plan";
    this.renderPlan();
  }

  /** Fit the map to the route, the geofence and the boat. */
  fit(boat?: LatLon | null): void {
    const p = this.editor.plan;
    const pts: LatLon[] = [...sequence(p), ...p.fence];
    if (this.boatShown) {
      const b = this.boat.getLatLng();
      pts.push([b.lat, b.lng]);
    } else if (boat) pts.push(boat);
    if (pts.length === 1) this.map.setView(pts[0], 17);
    else if (pts.length > 1) this.map.fitBounds(L.latLngBounds(pts), { padding: [40, 40], maxZoom: 18 });
  }

  // ---------------------------------------------------------------- Plan view (editing)

  private clickMap(p: LatLon): void {
    if (this.view !== "plan") return;
    const e = this.editor;
    const plan = e.plan;
    if (e.tool === "ends") {
      if (e.endTarget === "start") {
        e.change(edit.setStart(plan, p));
        if (!e.plan.end) e.setEndTarget("end");
      } else {
        e.change(edit.setEnd(plan, p));
      }
    } else if (e.tool === "route") {
      e.change(edit.addWaypoint(plan, p));
    } else {
      e.change(edit.addCorner(plan, p));
    }
  }

  private toolButtons(): void {
    const e = this.editor;
    const tools: [typeof e.tool, string][] = [["ends", "START / END"], ["route", "ROUTE"], ["fence", "GEOFENCE"]];
    this.toolstrip.replaceChildren(
      ...tools.map(([tool, label]) => h("button", { type: "button", class: tool === e.tool ? "on" : "", onclick: () => e.setTool(tool) }, label)),
      h("button", { type: "button", title: "Undo (Ctrl+Z)", disabled: !e.canUndo, onclick: () => e.undo() }, "UNDO"));
  }

  /** Rebuild the plan's layers (after every edit; cheap for 50 waypoints and 30 corners). */
  renderPlan(): void {
    this.planLayer.clearLayers();
    this.handles = L.layerGroup();
    this.routeLine = null;
    this.fencePoly = null;
    if (this.view !== "plan") return;
    this.toolButtons();

    const e = this.editor;
    const plan = e.plan;
    if (plan.fence.length >= 2) {
      this.fencePoly = L.polygon(plan.fence, fenceStyle).addTo(this.planLayer);
    }
    this.routeLine = L.polyline(sequence(plan), { color: ROUTE_COLOUR, weight: 3, interactive: false }).addTo(this.planLayer);
    this.handles.addTo(this.planLayer);

    const inside = insideFence(plan);
    const offset = plan.start ? 1 : 0;
    const bad = (seqIndex: number) => inside[seqIndex] === false;

    // Insert diamonds: route legs (route tool) or fence edges (fence tool).
    const seq = sequence(plan);
    if (e.tool === "route") {
      for (let i = 1; i < seq.length; i++) {
        this.insertHandle(seq[i - 1], seq[i], "leg", (p) => edit.insertWaypoint(e.plan, i - offset, p));
      }
    } else if (e.tool === "fence" && plan.fence.length >= 2) {
      const n = plan.fence.length;
      for (let k = 0; k < (n >= 3 ? n : 1); k++) {
        this.insertHandle(plan.fence[k], plan.fence[(k + 1) % n], "", (p) => edit.insertCorner(e.plan, k + 1, p));
      }
    }

    // Fence corners: handles only while the fence tool is active.
    if (e.tool === "fence") {
      plan.fence.forEach((c, k) => {
        this.dragMarker(c, icon("mk-corner", "", 14), 500, `Corner ${k + 1}`,
          (p) => edit.moveCorner(e.plan, k, p), () => edit.deleteCorner(e.plan, k));
      });
    }

    // Route markers: always draggable in the Plan view.
    plan.wp.forEach((w, i) => {
      this.dragMarker(w, icon(`mk-wp${bad(i + offset) ? " bad" : ""}`, String(i + 1), 26), 200, `Waypoint ${i + 1}`,
        (p) => edit.moveWaypoint(e.plan, i, p), () => edit.deleteWaypoint(e.plan, i));
    });
    if (plan.end) {
      this.dragMarker(plan.end, icon(`mk-end${bad(seq.length - 1) ? " bad" : ""}`, "E", 32), 300, "End",
        (p) => edit.setEnd(e.plan, p), () => edit.setEnd(e.plan, null));
    }
    if (plan.start) {
      this.dragMarker(plan.start, icon(`mk-start${bad(0) ? " bad" : ""}`, "S", 32), 300, "Start",
        (p) => edit.setStart(e.plan, p), () => edit.setStart(e.plan, null));
    }
  }

  private dragMarker(at: LatLon, ic: L.DivIcon, z: number, title: string, move: (p: LatLon) => Plan, remove: () => Plan): void {
    const m = L.marker(at, { icon: ic, draggable: true, keyboard: false, zIndexOffset: z, title: `${title} – drag to move, right-click to delete` });
    m.on("dragstart", () => this.planLayer.removeLayer(this.handles));
    m.on("drag", () => {
      const ll = m.getLatLng();
      this.preview(move([ll.lat, ll.lng]));
    });
    m.on("dragend", () => {
      const ll = m.getLatLng();
      this.editor.change(move([ll.lat, ll.lng]));
    });
    m.on("contextmenu", (ev: L.LeafletMouseEvent) => {
      L.DomEvent.preventDefault(ev.originalEvent);
      this.editor.change(remove());
    });
    m.addTo(this.planLayer);
  }

  private insertHandle(a: LatLon, b: LatLon, cls: string, insert: (p: LatLon) => Plan): void {
    const mid: LatLon = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const m = L.marker(mid, { icon: icon(`mk-mid ${cls}`.trim(), "", 10), draggable: true, keyboard: false, zIndexOffset: 100, title: "Click or drag to insert a point" });
    m.on("click", () => this.editor.change(insert(mid)));
    m.on("dragend", () => {
      const ll = m.getLatLng();
      this.editor.change(insert([ll.lat, ll.lng]));
    });
    m.addTo(this.handles);
  }

  /** While dragging: move only the lines (the markers are rebuilt when the drag ends). */
  private preview(plan: Plan): void {
    this.routeLine?.setLatLngs(sequence(plan));
    if (this.fencePoly) this.fencePoly.setLatLngs(plan.fence);
  }

  // ---------------------------------------------------------------- live layers

  /** Boat, track and (Live view) the route on the boat. Called on every state change. */
  renderLive(state: AppState, now: number): void {
    const tel = state.tel;
    const live = isLive(state, now);

    // The boat (in both views).
    if (tel && Number.isFinite(tel.lat) && Number.isFinite(tel.lon)) {
      this.boat.setLatLng([tel.lat, tel.lon]);
      if (!this.boatShown) {
        this.boat.addTo(this.map);
        this.boatShown = true;
      }
      const el = this.boat.getElement();
      el?.querySelector(".rot")?.setAttribute("transform", `rotate(${Math.round(tel.hdg)})`);
      const hull = el?.querySelector(".hull");
      hull?.setAttribute("fill", !live || !tel.fix ? "#9AA6B2" : tel.arm === ARM_ARMED ? "#FFC933" : "#FFFFFF");
      if (el) el.title = `Boat${live ? "" : " (old position)"}${tel.fix ? "" : " – no GPS fix"}`;
      // With nothing planned yet, show where the boat is (once).
      const p = this.editor.plan;
      if (!this.centredOnBoat && !p.start && !p.end && !p.wp.length) {
        this.map.setView([tel.lat, tel.lon], 17);
      }
      this.centredOnBoat = true;
    }

    // The track since the last "started" event this page saw.
    if (this.track.getLatLngs().length !== state.track.length) this.track.setLatLngs(state.track);

    if (this.view !== "live") {
      this.liveLayer.clearLayers();
      return;
    }
    // Route on the boat: rebuilt only when it or the boat's progress changes.
    const route = routeOnBoat(state.boatRoute, tel ? tel.route : undefined, this.editor.plan);
    const key = `${route?.id ?? "-"}|${route?.wp.length}|${tel?.wp ?? -1}|${tel?.mode ?? ""}`;
    if (key === this.liveKey) return;
    this.liveKey = key;
    this.liveLayer.clearLayers();
    if (!route) return;

    if (route.fence.length >= 3) L.polygon(route.fence, fenceStyle).addTo(this.liveLayer);
    const points = [route.start, ...route.wp, route.end];
    L.polyline(points, { color: ROUTE_COLOUR, weight: 3, dashArray: "1 8", lineCap: "round", interactive: false }).addTo(this.liveLayer);
    const next = tel?.wp ?? -1; // index into wp + [end]; -1 when not on a mission
    route.wp.forEach((w, i) => {
      const cls = next < 0 ? "" : i < next ? " done" : i === next ? " target" : "";
      L.marker(w, { icon: icon("mk-wp" + cls, String(i + 1), 26), interactive: false, keyboard: false }).addTo(this.liveLayer);
    });
    L.marker(route.end, { icon: icon("mk-end" + (next === route.wp.length ? " target" : ""), "E", 32), interactive: false, keyboard: false }).addTo(this.liveLayer);
    L.marker(route.start, { icon: icon("mk-start", "S", 32), interactive: false, keyboard: false }).addTo(this.liveLayer);
  }
}
