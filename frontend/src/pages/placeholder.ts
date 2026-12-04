// Pages that come in later milestones (Telemetry M5, Sensor M6, Runs M7).

import { h } from "../ui/dom";
import type { Page } from "./page";

export function placeholderPage(title: string, milestone: string): Page {
  const el = h("div", { class: "page-placeholder" },
    h("section", { class: "panel" },
      h("div", { class: "caption" }, h("h2", {}, title)),
      h("div", { class: "body" }, h("p", { class: "note" }, `Comes with milestone ${milestone} (docs/PLAN.md).`))));
  return { el, show() {}, hide() {}, tick() {} };
}
