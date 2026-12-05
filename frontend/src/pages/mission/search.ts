// Place search on the map: coordinates are read locally; names go through the backend to
// OpenStreetMap's Nominatim (needs internet; only on Enter, never while typing).

import L from "leaflet";
import { api, type Place } from "../../api/connection";
import type { LatLon } from "../../api/protocol";
import { parseCoords } from "../../route/coords";
import { h } from "../../ui/dom";

export class PlaceSearch {
  readonly el: HTMLElement;
  private input: HTMLInputElement;
  private results = h("div", { class: "search-results", hidden: true });
  private pin: L.CircleMarker | null = null;
  private busy = false;

  constructor(private map: L.Map) {
    this.input = h("input", { class: "input", type: "search", placeholder: "Search place or lat, lon", "aria-label": "Search a place or coordinates", spellcheck: "false" });
    this.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") void this.search();
      if (e.key === "Escape") this.clear();
    });
    const go = h("button", { type: "button", title: "Search (Enter)", onclick: () => void this.search() },
      h("span", { "aria-hidden": "true" }, "⌕"));
    this.el = h("div", { class: "search" }, h("div", { class: "search-box" }, this.input, go), this.results);
  }

  private clear(): void {
    this.results.hidden = true;
    this.input.value = "";
    this.pin?.remove();
    this.pin = null;
    this.input.blur();
  }

  private say(text: string, warn = false): void {
    this.results.replaceChildren(h("div", { class: `note${warn ? " warn" : ""}` }, text));
    this.results.hidden = false;
  }

  private async search(): Promise<void> {
    const text = this.input.value.trim();
    if (!text || this.busy) return;
    const p = parseCoords(text);
    if (p) {
      this.results.hidden = true;
      this.goTo(p);
      return;
    }
    this.busy = true;
    this.say("Searching…");
    try {
      const places = await api.geocode(text);
      if (!places.length) this.say("Nothing found", true);
      else if (places.length === 1) this.pick(places[0]);
      else this.list(places);
    } catch (e) {
      this.say((e as Error).message, true);
    } finally {
      this.busy = false;
    }
  }

  private list(places: Place[]): void {
    this.results.replaceChildren(
      ...places.map((place) => h("button", { type: "button", title: place.name, onclick: () => this.pick(place) }, place.name)),
      h("div", { class: "note credit" }, "Search: Nominatim · © OpenStreetMap contributors"));
    this.results.hidden = false;
  }

  private pick(place: Place): void {
    this.results.hidden = true;
    const box = place.bbox;
    if (box) this.map.fitBounds([[box[0], box[2]], [box[1], box[3]]], { maxZoom: 17 });
    this.goTo([place.lat, place.lon], !box);
  }

  private goTo(p: LatLon, zoom = true): void {
    if (zoom) this.map.setView(p, Math.max(this.map.getZoom(), 16));
    this.pin?.remove();
    this.pin = L.circleMarker(p, { radius: 7, color: "#000", weight: 2, fillColor: "#FFC933", fillOpacity: 1, interactive: false }).addTo(this.map);
  }
}
