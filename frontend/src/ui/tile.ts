// An instrument tile: label, big value + unit, and a small line under it (age when stale).

import { h, setClass, setText } from "./dom";

export class Tile {
  readonly el: HTMLElement;
  readonly value: HTMLElement;
  private unit: HTMLElement;
  private sub = h("span", { class: "tile-sub" });

  constructor(label: string, unit = "", valueClass = "") {
    this.value = h("span", { class: `value ${valueClass}`.trim() }, "--");
    this.unit = h("span", { class: "unit" }, unit);
    this.el = h("div", { class: "readout tile" }, h("span", { class: "label" }, label), h("div", {}, this.value, this.unit), this.sub);
  }

  set(value: string, sub = "", unit?: string): void {
    setText(this.value, value);
    setText(this.sub, sub);
    if (unit !== undefined) setText(this.unit, unit);
  }

  /** A value that is an element (e.g. a badge); rebuilt only when `key` changes. */
  setNode(key: string, make: () => Node, sub = ""): void {
    if (this.value.dataset.key !== key) {
      this.value.dataset.key = key;
      this.value.replaceChildren(make());
    }
    setText(this.sub, sub);
  }

  /** Greyed with its age in orange when the value is old. */
  stale(on: boolean, age = ""): void {
    setClass(this.el, "stale", on);
    if (on && age) setText(this.sub, age);
    setClass(this.sub, "age", on && !!age);
  }
}
