// The Runs map: one stored run with its route, geofence, track and the boat's samples.
// Vector layers and div icons only, so everything is drawn without map tiles too.
// A sample is a dot where the boat said it was, coloured by the boat's answer. The optional
// heat map (heatmap.ts) is a picture between the samples, labelled as such.

import L from "leaflet";
import type { LatLon } from "../../api/protocol";
import type { RunReview, RunSample } from "../../api/runs";
import { h, s } from "../../ui/dom";
import { fmtClock } from "../../ui/format";
import { help } from "../../ui/help";
import { saysBadge, saysClass, saysWord } from "../../ui/says";
import { HEAT, HEAT_GRADIENT, heatGrid, heatPoints, paint } from "./heatmap";
import { wheelZoom } from "../mission/wheelzoom";

const DEFAULT_CENTER: LatLon = [54.911, 9.785]; // Sønderborg, as on the Mission page
const ROUTE_COLOUR = "#1F2A33";
const FENCE_COLOUR = "#D6336C";
const TRACK_COLOUR = "#9C00FF";
const FIT_PATH = "M4 9 V4 H9 M15 4 H20 V9 M20 15 V20 H15 M9 20 H4 V15";

const STATES = ["cyano", "algae", "clear", "uncertain"];
const HEAT_KEY = "boatcompanion.runs.heat";
const HEAT_TIP = "A picture, not measurements: only the dots were measured. Between them the boat's cyano signal (chl_amber, as a share of its own threshold) is spread out by inverse-distance weighting, faded out " + `${HEAT.reach} m from the nearest sample and cut to the geofence. Few samples give a rough picture.`;

function dot(state: string): HTMLElement {
  return h("span", { class: `mk-dot dot-${saysClass(state)}` });
}

function sampleIcon(state: string, selected: boolean): L.DivIcon {
  return L.divIcon({ className: "", html: `<div class="mk-dot dot-${saysClass(state)}${selected ? " sel" : ""}"></div>`, iconSize: [18, 18], iconAnchor: [9, 9] });
}

function icon(cls: string, text: string, size: number): L.DivIcon {
  return L.divIcon({ className: "", html: `<div class="mk ${cls}">${text}</div>`, iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
}

function hasPos(smp: RunSample): smp is RunSample & { lat: number; lon: number } {
  return typeof smp.lat === "number" && typeof smp.lon === "number";
}

/** The tooltip: the boat's own values, as text. */
function sampleTip(smp: RunSample): HTMLElement {
  const signal = smp.why.chl_amber;
  const min = smp.why.chl_amber_min;
  return h("div", { class: "sample-tip" },
    h("div", {}, h("b", {}, `#${smp.test_seq ?? "?"}`), " ", saysBadge(smp.state)),
    smp.label ? h("div", {}, smp.label) : null,
    h("div", { class: "mono" }, `${smp.ms !== null ? fmtClock(smp.ms) : "?"} · ${smp.lat?.toFixed(6)}, ${smp.lon?.toFixed(6)}`),
    typeof signal === "number" ? h("div", { class: "mono" }, `chl_amber ${signal} %${typeof min === "number" ? ` (threshold ${min} %)` : ""}`) : null);
}

export class RunMap {
  readonly map: L.Map;
  private layer = L.layerGroup();
  private samples: (L.Marker | null)[] = []; // by sample index; null without a position
  private review: RunReview | null = null;
  private selected = -1;
  private needsFit = false;
  private legend = h("div", { class: "map-chip legend-box" });
  private emptyChip = h("div", { class: "map-chip" }, "No run selected");
  private offlineChip = h("div", { class: "map-chip", hidden: true }, "Map tiles not loading (offline?) – the run is still drawn");
  private heat: L.ImageOverlay | null = null;
  private heatOn = localStorage.getItem(HEAT_KEY) === "1";
  private heatBox: HTMLInputElement;
  private heatChip: HTMLElement;
  private heatLegend: HTMLElement;

  constructor(private container: HTMLElement, private onSample: (i: number) => void) {
    this.map = L.map(container, { zoomControl: false, attributionControl: true, scrollWheelZoom: false, zoomSnap: 0.25 }).setView(DEFAULT_CENTER, 15);
    wheelZoom(this.map);
    const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(this.map);
    tiles.on("tileerror", () => (this.offlineChip.hidden = false));
    tiles.on("tileload", () => (this.offlineChip.hidden = true));
    L.control.zoom({ position: "topright" }).addTo(this.map);
    const Fit = L.Control.extend({
      onAdd: () => {
        const a = h("a", { href: "#", class: "icon", title: "Show the whole run", role: "button", "aria-label": "Show the whole run" },
          s("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" }, s("path", { d: FIT_PATH })));
        a.addEventListener("click", (e) => {
          e.preventDefault();
          this.fit();
        });
        const bar = h("div", { class: "leaflet-bar" }, a);
        L.DomEvent.disableClickPropagation(bar);
        return bar;
      },
    });
    new Fit({ position: "topright" }).addTo(this.map);
    L.control.scale({ imperial: false, position: "bottomright" }).addTo(this.map);
    this.map.attributionControl.setPrefix(false);
    this.layer.addTo(this.map);
    this.map.createPane("heat").style.zIndex = "350"; // under the route, track and dots

    this.heatBox = h("input", { type: "checkbox", onchange: () => this.setHeat(this.heatBox.checked) });
    this.heatBox.checked = this.heatOn;
    this.heatLegend = h("div", { class: "heat-legend" },
      h("div", { class: "heat-title" }, "CYANO SIGNAL · VISUALISATION, NOT MEASURED"),
      h("div", { class: "heat-bar", style: `background: ${HEAT_GRADIENT}` }),
      h("div", { class: "heat-scale" }, h("span", {}, "none"), h("span", {}, "boat's threshold"), h("span", {}, `${HEAT.top}×`)));
    this.heatChip = h("div", { class: "map-chip heat-chip" },
      h("div", { class: "row" }, h("label", { class: "check" }, this.heatBox, "Heat map"), help(HEAT_TIP)), this.heatLegend);

    const top = h("div", { class: "map-overlay top" }, this.legend, this.emptyChip, this.offlineChip);
    const bottom = h("div", { class: "map-overlay bottom" }, this.heatChip);
    for (const el of [top, bottom]) {
      L.DomEvent.disableClickPropagation(el);
      L.DomEvent.disableScrollPropagation(el);
      container.append(el);
    }
    // A hidden page has no size: fit once it is shown.
    new ResizeObserver(() => {
      this.map.invalidateSize();
      if (this.needsFit && container.clientWidth > 0) this.fit();
    }).observe(container);
  }

  /** Draw a run (null: nothing selected). */
  show(review: RunReview | null): void {
    this.review = review;
    this.selected = -1;
    this.layer.clearLayers();
    this.samples = [];
    this.emptyChip.hidden = !!review;
    this.legend.hidden = !review;
    this.renderHeat();
    if (!review) return;

    const route = review.route;
    if (route && route.fence.length >= 3) {
      L.polygon(route.fence, { color: FENCE_COLOUR, weight: 2, dashArray: "8 6", fillColor: FENCE_COLOUR, fillOpacity: 0.05, interactive: false }).addTo(this.layer);
    }
    if (route) {
      const pts = [route.start, ...route.wp, route.end].filter((p): p is LatLon => !!p);
      L.polyline(pts, { color: ROUTE_COLOUR, weight: 3, dashArray: "1 8", lineCap: "round", interactive: false }).addTo(this.layer);
    }
    L.polyline(review.track, { color: TRACK_COLOUR, weight: 3, opacity: 0.9, interactive: false }).addTo(this.layer);
    if (route) {
      route.wp.forEach((w, i) => L.marker(w, { icon: icon("mk-wp small", String(i + 1), 22), interactive: false, keyboard: false }).addTo(this.layer));
      if (route.end) L.marker(route.end, { icon: icon("mk-end", "E", 28), interactive: false, keyboard: false }).addTo(this.layer);
      if (route.start) L.marker(route.start, { icon: icon("mk-start", "S", 28), interactive: false, keyboard: false }).addTo(this.layer);
    }
    this.samples = review.samples.map((smp, i) => {
      if (!hasPos(smp)) return null;
      const m = L.marker([smp.lat, smp.lon], { icon: sampleIcon(smp.state, false), keyboard: false, zIndexOffset: 500, title: "" });
      m.bindTooltip(sampleTip(smp), { direction: "top", offset: [0, -8] });
      m.on("click", () => this.onSample(i));
      return m.addTo(this.layer);
    });
    this.renderLegend(review);
    this.needsFit = true;
    if (this.container.clientWidth > 0) this.fit();
  }

  /** Highlight one sample and bring it into view (from the samples table). */
  select(i: number, pan: boolean): void {
    const old = this.samples[this.selected];
    const smp = this.review?.samples[this.selected];
    if (old && smp) old.setIcon(sampleIcon(smp.state, false));
    this.selected = i;
    const m = this.samples[i];
    const now = this.review?.samples[i];
    if (!m || !now) return;
    m.setIcon(sampleIcon(now.state, true));
    if (pan) this.map.panTo(m.getLatLng());
    m.openTooltip();
  }

  fit(): void {
    const r = this.review;
    if (!r) return;
    this.needsFit = false;
    const route = r.route;
    const pts: LatLon[] = [...r.track, ...(route ? [route.start, ...route.wp, route.end].filter((p): p is LatLon => !!p) : []), ...(route?.fence ?? [])];
    for (const smp of r.samples) if (hasPos(smp)) pts.push([smp.lat, smp.lon]);
    if (pts.length === 1) this.map.setView(pts[0], 17);
    else if (pts.length > 1) this.map.fitBounds(L.latLngBounds(pts), { padding: [40, 40], maxZoom: 18 });
  }

  private setHeat(on: boolean): void {
    this.heatOn = on;
    try {
      localStorage.setItem(HEAT_KEY, on ? "1" : "0");
    } catch {
      // not kept; fine
    }
    this.renderHeat();
  }

  /** The heat map of the shown run, when it is switched on and the run has signal values. */
  private renderHeat(): void {
    this.heat?.remove();
    this.heat = null;
    const r = this.review;
    const points = r ? heatPoints(r.samples) : [];
    this.heatChip.hidden = !r;
    this.heatBox.disabled = !points.length;
    this.heatBox.parentElement!.title = points.length ? "" : "no samples with a signal value in this run";
    this.heatLegend.hidden = !this.heatOn || !points.length;
    if (!this.heatOn || !points.length) return;
    const grid = heatGrid(points, r?.route?.fence ?? []);
    if (!grid) return;
    const bounds = L.latLngBounds([grid.south, grid.west], [grid.north, grid.east]);
    this.heat = L.imageOverlay(paint(grid).toDataURL(), bounds, { pane: "heat", opacity: 0.6, interactive: false, className: "heat-img" }).addTo(this.map);
  }

  private renderLegend(r: RunReview): void {
    const counts = r.stats.by_state;
    const states = [...STATES.filter((st) => counts[st]), ...Object.keys(counts).filter((st) => !STATES.includes(st))];
    const noPos = r.samples.filter((smp) => !hasPos(smp)).length;
    const rows = [
      ...states.map((st) => h("div", { class: "legend-row" }, dot(st), `${saysWord(st).toLowerCase()} · ${counts[st]}`)),
      r.samples.length ? null : h("div", { class: "legend-row note" }, "no samples"),
      noPos ? h("div", { class: "legend-row note" }, `${noPos} without a position`) : null,
      h("div", { class: "legend-row" }, h("i", { class: "line", style: `border-color: ${TRACK_COLOUR}` }), "track"),
      r.route ? h("div", { class: "legend-row" }, h("i", { class: "line", style: "border-top-style: dotted; border-color: #C9D1D9" }), "route") : null,
      r.route?.fence.length ? h("div", { class: "legend-row" }, h("i", { class: "line", style: `border-top-style: dashed; border-color: ${FENCE_COLOUR}` }), "geofence") : null,
    ];
    this.legend.replaceChildren(...rows.filter((x): x is HTMLDivElement => !!x));
  }
}
