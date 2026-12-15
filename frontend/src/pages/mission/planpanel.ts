// The Plan view's side panel: name, the three steps, checks, file and boat actions.
// Errors and refusals are shown inline; no pop-ups.

import { api, type Connection, type RouteFileInfo } from "../../api/connection";
import { CMD_ARM, whyText } from "../../api/protocol";
import { allPass, runChecks, stepPasses, type Check, type Step } from "../../route/checks";
import { coverArea, MAX_PASSES, type CoverOptions } from "../../route/coverage";
import { proposeFence } from "../../route/fence";
import { download, fromGeoJSON, toGeoJSON, toGPX } from "../../route/files";
import { emptyPlan, matchesBoatRoute, routeLength, sequence, toUpload } from "../../route/model";
import { armButton, uploadButton } from "../../state/rules";
import type { AppState } from "../../state/store";
import { NoFixBox } from "./nofix";
import { BoatSettings } from "../../ui/boatsettings";

// Cover-area patterns larger than this make the map editor slow. Not a protocol limit: the
// boat takes any number of waypoints (PROTOCOL.md section 8).
const COVER_MAX = 5000;
import { h, setClass, setEnabled, setText } from "../../ui/dom";
import { fmtDistance } from "../../ui/format";
import { help } from "../../ui/help";
import { TOOL_STEP, type Editor, type Tool } from "./editor";

const STEP_TITLES: Record<Step, string> = { ends: "START / END", route: "ROUTE", fence: "GEOFENCE" };
const STEPS: Step[] = ["ends", "route", "fence"];
const DEFAULT_SPACING = 10; // m between cover-area lines

function message(el: HTMLElement, text: string, kind: "" | "good" | "bad" = ""): void {
  setText(el, text);
  el.className = `msg-line ${kind}`.trim();
}

function safeFileName(name: string): string {
  return name.trim().replace(/[^A-Za-z0-9 _-]/g, "_").slice(0, 60).trim() || "route";
}

export class PlanPanel {
  readonly el: HTMLElement;
  private state: AppState | null = null;
  private checks: Check[] = [];
  private showAllChecks = false;

  private nameInput: HTMLInputElement;
  private unsavedMark: HTMLElement;
  private steps = h("div", { class: "steps" });
  private closedSteps = new Set<Step>(); // all open by default; a header click hides one
  private lastTool: Tool | null = null;
  private marginInput: HTMLInputElement;
  private spacingInput: HTMLInputElement;
  private passesInput: HTMLInputElement;
  private crossSelect: HTMLSelectElement;
  private coverInfo = h("div", { class: "note" });
  private generateBtn: HTMLButtonElement | null = null;
  private checksGroup: HTMLFieldSetElement;
  private checksList = h("ul", { class: "checks" });
  private checksMore = h("button", { type: "button", class: "link-btn" });

  private saveBtn: HTMLButtonElement;
  private openBtn: HTMLButtonElement;
  private exportBtn: HTMLButtonElement;
  private newBtn: HTMLButtonElement;
  private picker = h("div", { class: "picker", hidden: true });
  private exportBox: HTMLElement;
  private fileMsg = h("div", { class: "msg-line" });
  private newArmedUntil = 0;

  private onBoat = h("span", { class: "mono" });
  private onBoatMatch = h("span", { class: "note" });
  private uploadBtn: HTMLButtonElement;
  private uploadMsg = h("div", { class: "msg-line" });
  private uploading = false;
  private armBtn: HTMLButtonElement;
  private armMsg = h("div", { class: "msg-line" });
  private arming = false;
  private noFix = new NoFixBox();
  private settings: BoatSettings;

  constructor(private editor: Editor, private connection: Connection, private onSwitchView: () => void) {
    this.settings = new BoatSettings(connection);
    this.nameInput = h("input", { class: "input", maxlength: 60, "aria-label": "Route name" });
    this.nameInput.addEventListener("change", () => {
      const name = this.nameInput.value.trim() || "Route";
      if (name !== editor.plan.name) editor.change({ ...editor.plan, name });
    });
    this.unsavedMark = h("span", { class: "note warn", title: "Not saved to a file yet (the browser keeps a copy)" }, "● unsaved");

    this.marginInput = h("input", { class: "input mono", type: "number", min: 2, max: 500, step: 1, style: "width: 70px", "aria-label": "Margin in metres" });
    this.marginInput.addEventListener("change", () => {
      const m = Number(this.marginInput.value);
      if (Number.isFinite(m) && m >= 2 && m <= 500) editor.change({ ...editor.plan, margin: Math.round(m) });
      else this.marginInput.value = String(editor.plan.margin);
    });

    this.spacingInput = h("input", { class: "input mono", type: "number", min: 2, max: 200, step: 1, value: DEFAULT_SPACING, style: "width: 64px", "aria-label": "Line spacing in metres" });
    this.spacingInput.addEventListener("input", () => this.renderCoverInfo());
    this.passesInput = h("input", { class: "input mono", type: "number", min: 1, max: MAX_PASSES, step: 1, value: 1, style: "width: 48px", "aria-label": "Passes" });
    this.passesInput.addEventListener("input", () => this.renderCoverInfo());
    this.crossSelect = h("select", { class: "input", style: "width: auto", "aria-label": "Criss-cross" },
      ...["none", "+ 90°", "+ 90°, 45°", "+ 90°, 45°, 135°"].map((label, i) => h("option", { value: i + 1 }, label)));
    this.crossSelect.addEventListener("change", () => this.renderCoverInfo());

    this.checksMore.addEventListener("click", () => {
      this.showAllChecks = !this.showAllChecks;
      this.renderChecks();
    });
    this.checksGroup = h("fieldset", { class: "group" },
      h("legend", {}, "Checks", help("Every check must pass before the route can be exported or uploaded. There is no land / water check: you place the points.")),
      this.checksList, this.checksMore);

    // ---- file ----
    this.saveBtn = h("button", { class: "btn", type: "button", onclick: () => void this.save() }, "Save");
    this.openBtn = h("button", { class: "btn", type: "button", onclick: () => void this.togglePicker() }, "Open…");
    this.exportBtn = h("button", { class: "btn", type: "button", onclick: () => { this.exportBox.hidden = !this.exportBox.hidden; } }, "Export…");
    this.newBtn = h("button", { class: "btn", type: "button", onclick: () => this.newPlan() }, "New");
    this.exportBox = h("div", { class: "row", hidden: true },
      h("button", { class: "btn small", type: "button", onclick: () => this.export("geojson") }, "GeoJSON"),
      h("button", { class: "btn small", type: "button", onclick: () => this.export("gpx") }, "GPX"),
      help("GeoJSON keeps everything (route, geofence, area). GPX has the route only."));

    // ---- boat ----
    this.uploadBtn = h("button", { class: "btn purple", type: "button", onclick: () => void this.upload() }, "UPLOAD ROUTE");
    this.armBtn = h("button", { class: "btn big arm", type: "button", onclick: () => void this.arm() }, "ARM");

    this.el = h("section", { class: "panel" },
      h("div", { class: "caption" }, h("h2", {}, "Plan"),
        h("div", { class: "right" },
          h("button", { class: "mini", type: "button", onclick: () => this.onSwitchView(), title: "Show the Live view (it opens by itself when the boat is armed)" }, "⇄ Live view"))),
      h("div", { class: "body" },
        h("div", { class: "field" },
          h("div", { class: "row" }, h("label", {}, "Route name"), h("span", { class: "spacer" }), this.unsavedMark),
          this.nameInput),
        this.steps,
        this.checksGroup,
        h("fieldset", { class: "group" },
          h("legend", {}, "File", help("Save keeps the route in Documents\\BoatCompanion\\routes (also unfinished ones). Export downloads a copy.")),
          h("div", { class: "row buttons" }, this.saveBtn, this.openBtn, this.exportBtn, this.newBtn),
          this.picker, this.exportBox, this.fileMsg),
        h("fieldset", { class: "group" },
          h("legend", {}, "Boat", help("Upload puts this plan on the boat (only while it is disarmed). ARM is one click and needs this plan on the boat; START is on the Live view.")),
          h("div", { class: "row" }, h("span", { class: "label" }, "ON BOAT"), this.onBoat, this.onBoatMatch),
          h("div", { class: "row", style: "margin-top: 8px" }, this.uploadBtn),
          this.uploadMsg,
          h("div", { class: "grid2", style: "grid-template-columns: 1fr" }, this.armBtn),
          this.noFix.el,
          this.armMsg),
        this.settings.el));

    editor.onChange(() => this.renderPlan());
    this.renderPlan();
  }

  // ---------------------------------------------------------------- rendering

  /** After an edit: steps, checks, file buttons. */
  renderPlan(): void {
    const plan = this.editor.plan;
    this.checks = runChecks(plan);
    if (document.activeElement !== this.nameInput) this.nameInput.value = plan.name;
    if (document.activeElement !== this.marginInput) this.marginInput.value = String(plan.margin);
    this.unsavedMark.hidden = !this.editor.unsaved;
    this.renderSteps();
    this.renderChecks();
    const pass = allPass(this.checks);
    setEnabled(this.exportBtn, pass, "fix the failing checks first");
    if (!pass) this.exportBox.hidden = true;
    if (this.state) this.render(this.state, Date.now());
  }

  private renderSteps(): void {
    const plan = this.editor.plan;
    const tool = this.editor.tool;
    // Choosing a tool (toolstrip, keys) opens its step if it was hidden.
    if (tool && tool !== this.lastTool) this.closedSteps.delete(TOOL_STEP[tool]);
    this.lastTool = tool;
    const info: Record<Step, string> = {
      ends: `${plan.start ? "S" : "–"} ${plan.end ? "E" : "–"}`,
      route: `${plan.wp.length} WP · ${fmtDistance(routeLength(sequence(plan)))}`,
      fence: `${plan.fence.length} corners`,
    };
    const children: HTMLElement[] = [];
    STEPS.forEach((step, i) => {
      const ok = stepPasses(this.checks, step);
      const open = !this.closedSteps.has(step);
      const active = !!tool && TOOL_STEP[tool] === step;
      children.push(h("button", { type: "button", class: `step${active ? " active" : ""}${open ? " open" : ""}`, "aria-expanded": String(open), title: open ? "Hide" : "Show", onclick: () => this.toggleStep(step) },
        h("span", { class: `tick${ok ? "" : " todo"}` }, ok ? "✓" : String(i + 1)),
        h("span", { class: "label", style: "font-size: 11px; color: inherit" }, STEP_TITLES[step]),
        h("span", { class: "info" }, info[step]),
        h("span", { class: "fold" }, open ? "▾" : "▸")));
      if (open) children.push(this.stepDetail(step));
    });
    this.steps.replaceChildren(...children);
  }

  private toggleStep(step: Step): void {
    if (!this.closedSteps.delete(step)) this.closedSteps.add(step);
    this.renderSteps();
  }

  /** A button that switches a map tool on / off. */
  private toolButton(tool: Tool, label: string): HTMLButtonElement {
    const e = this.editor;
    return h("button", { type: "button", class: `btn small${e.tool === tool ? " pressed" : ""}`, onclick: () => e.setTool(e.tool === tool ? null : tool) }, label);
  }

  private stepDetail(step: Step): HTMLElement {
    const e = this.editor;
    if (step === "ends") {
      return h("div", { class: "step-detail" }, h("span", { class: "note" }, "Place:"), this.toolButton("start", "Start"), this.toolButton("end", "End"),
        h("span", { class: "spacer" }),
        help("Pick Start or End, then click the map. Drag a marker to move it. The boat drives Start → waypoints → End and disarms itself at the end."));
    }
    if (step === "route") {
      const generate = h("button", { class: "btn small", type: "button", onclick: () => this.cover() }, "Generate route");
      const clear = h("button", { class: "btn small", type: "button", onclick: () => e.change({ ...e.plan, area: [] }) }, "Clear");
      setEnabled(clear, e.plan.area.length > 0);
      this.generateBtn = generate;
      this.renderCoverInfo();
      return h("div", { class: "step-detail column" },
        h("div", { class: "row" }, this.toolButton("route", "Add waypoints"), h("span", { class: "spacer" }),
          help("Click the map to add waypoints at the end. Click a small diamond on a line to insert one. Select a point (click) and press Delete, or right-click it for more.")),
        h("div", { class: "sub" },
          h("div", { class: "row" }, h("span", { class: "label" }, "COVER AREA"), h("span", { class: "spacer" }),
            help("Draw the area (click its corners), then Generate: back-and-forth lines over the area, from the corner nearest Start. Criss-cross drives the area again at 90° (then 45°, 135°). Passes repeats it all. Replaces the waypoints (Undo brings them back).")),
          h("div", { class: "row" }, this.toolButton("area", "Draw area"), clear,
            h("span", { class: "note" }, "Spacing"), this.spacingInput, h("span", { class: "note" }, "m")),
          h("div", { class: "row" }, h("span", { class: "note" }, "Criss-cross"), this.crossSelect,
            h("span", { class: "note" }, "Passes"), this.passesInput),
          h("div", { class: "row" }, generate, this.coverInfo)));
    }
    const auto = h("button", { class: "btn small", type: "button", onclick: () => this.proposeFence() }, e.plan.fence.length ? "Regenerate" : "Auto-generate");
    setEnabled(auto, sequence(e.plan).length >= 1, "place the route first");
    return h("div", { class: "step-detail column" },
      h("div", { class: "row" }, this.toolButton("fence", "Add corners"), h("span", { class: "spacer" }),
        help("Auto-generate draws a geofence around the route with this margin. Then drag corners to keep it on the water, click a diamond to insert one, select one and press Delete to remove it. The boat disarms itself if it leaves the geofence.")),
      h("div", { class: "row" }, h("span", { class: "note" }, "Margin"), this.marginInput, h("span", { class: "note" }, "m"), auto));
  }

  /** The cover settings, or null with the reason when one is invalid. */
  private coverOptions(): CoverOptions | string {
    const plan = this.editor.plan;
    const spacing = this.spacing();
    const passes = Number(this.passesInput.value);
    const passesOk = Number.isInteger(passes) && passes >= 1 && passes <= MAX_PASSES;
    this.spacingInput.classList.toggle("invalid", spacing === null);
    this.passesInput.classList.toggle("invalid", !passesOk);
    if (plan.area.length < 3) return "Draw the area first (3+ corners)";
    if (spacing === null) return "Spacing: 2–200 m";
    if (!passesOk) return `Passes: 1–${MAX_PASSES}`;
    return { spacing, passes, crossings: Number(this.crossSelect.value), from: plan.start, to: plan.end };
  }

  private spacing(): number | null {
    const v = Number(this.spacingInput.value);
    return Number.isFinite(v) && v >= 2 && v <= 200 ? v : null;
  }

  /** What Generate would make, updated while typing. */
  private renderCoverInfo(): void {
    const o = this.coverOptions();
    let text: string;
    let ok = false;
    if (typeof o === "string") text = o;
    else {
      const c = coverArea(this.editor.plan.area, o);
      ok = c.points.length > 0 && c.points.length <= COVER_MAX;
      text = `${c.lines} lines · ${c.points.length} WP · ${fmtDistance(routeLength(c.points))}`;
      if (c.points.length > COVER_MAX) text += ` (too many for the editor, max ${COVER_MAX}: wider spacing)`;
      else if (!c.convex) text += " · area not convex: lines may leave it";
    }
    setText(this.coverInfo, text);
    this.coverInfo.className = ok ? "note" : "note warn";
    if (this.generateBtn) setEnabled(this.generateBtn, ok, text);
  }

  private cover(): void {
    const o = this.coverOptions();
    if (typeof o === "string") return;
    const c = coverArea(this.editor.plan.area, o);
    if (!c.points.length || c.points.length > COVER_MAX) return;
    this.editor.change({ ...this.editor.plan, wp: c.points });
    this.editor.setTool(null);
  }

  private proposeFence(): void {
    const plan = this.editor.plan;
    this.editor.change({ ...plan, fence: proposeFence(sequence(plan), plan.margin) });
  }

  private renderChecks(): void {
    const bad = this.checks.filter((c) => !c.ok);
    const good = this.checks.filter((c) => c.ok);
    const shown = this.showAllChecks ? [...bad, ...good] : bad;
    this.checksList.replaceChildren(...shown.map((c) =>
      h("li", { class: c.ok ? "good" : "bad" }, h("span", {}, c.ok ? "✓" : "✕"), h("span", {}, c.text))));
    if (!bad.length && !this.showAllChecks) this.checksList.append(h("li", { class: "good", style: "color: var(--green)" }, h("span", {}, "✓"), h("span", {}, "All checks pass")));
    setText(this.checksMore, this.showAllChecks ? "hide passing" : `${good.length} pass · show`);
    this.checksMore.hidden = good.length === 0;
    setClass(this.checksGroup, "attention", bad.length > 0);
  }

  /** On every state change and every 0.5 s: the boat part. */
  render(state: AppState, now: number): void {
    this.state = state;
    const plan = this.editor.plan;
    const tel = state.tel;
    const onBoat = tel?.route ?? null;
    const matches = !!onBoat && state.boatRoute?.id === onBoat && matchesBoatRoute(plan, state.boatRoute);
    setText(this.onBoat, tel ? onBoat ?? "no route" : "--");
    setText(this.onBoatMatch, matches ? "= this plan" : onBoat ? "≠ this plan" : "");
    this.onBoatMatch.className = matches ? "note ok-text" : "note warn";

    const up = uploadButton(state, now, allPass(this.checks));
    setEnabled(this.uploadBtn, up.enabled && !this.uploading, this.uploading ? "an upload is running" : up.reason);
    if (state.upload?.state === "sending" && this.uploading) {
      message(this.uploadMsg, `Sending ${state.upload.done} / ${state.upload.total}…`);
    }
    const arm = armButton(state, now, matches);
    setEnabled(this.armBtn, arm.enabled && !this.arming, this.arming ? "waiting for the boat" : arm.reason);
    this.noFix.render(state, now);
    this.settings.render(state);
  }

  // ---------------------------------------------------------------- actions

  private async upload(): Promise<void> {
    if (!allPass(this.checks)) return;
    this.uploading = true;
    message(this.uploadMsg, "Sending…");
    this.refresh();
    try {
      const r = await api.uploadRoute(toUpload(this.editor.plan));
      if (r.ok) message(this.uploadMsg, `On the boat: ${r.route}`, "good");
      else message(this.uploadMsg, "Not taken: " + whyText(r.why), "bad");
    } catch (e) {
      message(this.uploadMsg, "Upload failed: " + (e as Error).message, "bad");
    } finally {
      this.uploading = false;
      this.refresh();
    }
  }

  private async arm(): Promise<void> {
    this.arming = true;
    message(this.armMsg, "");
    this.refresh();
    const r = await this.connection.command(CMD_ARM, this.noFix.armArgs());
    this.arming = false;
    this.noFix.answer(r.ok, r.why);
    // Success shows in the boat's own state (ARMED band, Live view); only problems are written.
    if (!r.ok) message(this.armMsg, (r.notSent ? "Not sent: " : "Arm refused: ") + whyText(r.why), "bad");
    this.refresh();
  }

  private refresh(): void {
    if (this.state) this.render(this.state, Date.now());
  }

  private async save(): Promise<void> {
    const plan = this.editor.plan;
    try {
      const r = await api.saveRoute(plan.name, toGeoJSON(plan, !allPass(this.checks)));
      this.editor.markSaved();
      message(this.fileMsg, `Saved: ${r.file}` + (allPass(this.checks) ? "" : " (draft)"), "good");
    } catch (e) {
      message(this.fileMsg, "Not saved: " + (e as Error).message, "bad");
    }
  }

  private async togglePicker(): Promise<void> {
    if (!this.picker.hidden) {
      this.picker.hidden = true;
      return;
    }
    let routes: RouteFileInfo[];
    try {
      routes = await api.listRoutes();
    } catch (e) {
      message(this.fileMsg, "Cannot list routes: " + (e as Error).message, "bad");
      return;
    }
    const fromDisk = h("input", { type: "file", accept: ".geojson,.json,application/geo+json", hidden: true });
    fromDisk.addEventListener("change", () => void this.openFromDisk(fromDisk.files?.[0]));
    this.picker.replaceChildren(
      ...routes.map((r) => {
        const when = new Date(r.modified_ms).toLocaleString([], { dateStyle: "short", timeStyle: "short" });
        const note = r.unreadable ? " · unreadable" : r.draft ? " · draft" : "";
        const b = h("button", { type: "button", onclick: () => void this.openSaved(r) }, `${r.name}  `, h("span", { class: "note" }, when + note));
        b.disabled = !!r.unreadable;
        return b;
      }),
      h("button", { type: "button", onclick: () => fromDisk.click() }, h("span", { class: "note" }, routes.length ? "Other file…" : "No saved routes. Open a file…")),
      fromDisk);
    this.picker.hidden = false;
  }

  private async openSaved(info: RouteFileInfo): Promise<void> {
    try {
      const data = await api.loadRoute(info.file);
      this.editor.replace(fromGeoJSON(data, info.name), true);
      this.picker.hidden = true;
      message(this.fileMsg, `Opened: ${info.file}`, "good");
    } catch (e) {
      message(this.fileMsg, "Cannot open: " + (e as Error).message, "bad");
    }
  }

  private async openFromDisk(file: File | undefined): Promise<void> {
    if (!file) return;
    try {
      const plan = fromGeoJSON(JSON.parse(await file.text()), file.name.replace(/\.[^.]*$/, ""));
      this.editor.replace(plan, false); // not in the routes folder yet: "unsaved"
      this.picker.hidden = true;
      message(this.fileMsg, `Opened: ${file.name} (Save puts it in the routes folder)`, "good");
    } catch (e) {
      message(this.fileMsg, "Cannot open: " + (e as Error).message, "bad");
    }
  }

  private export(kind: "geojson" | "gpx"): void {
    const plan = this.editor.plan;
    const base = safeFileName(plan.name);
    if (kind === "geojson") download(base + ".geojson", JSON.stringify(toGeoJSON(plan, false), null, 2), "application/geo+json");
    else download(base + ".gpx", toGPX(plan), "application/gpx+xml");
    this.exportBox.hidden = true;
  }

  /** New plan. With unsaved changes it takes a second click within 3 s (no dialog); Undo also brings it back. */
  private newPlan(): void {
    const now = Date.now();
    if (this.editor.unsaved && now > this.newArmedUntil) {
      this.newArmedUntil = now + 3000;
      setText(this.newBtn, "Discard?");
      setTimeout(() => setText(this.newBtn, "New"), 3000);
      return;
    }
    this.newArmedUntil = 0;
    setText(this.newBtn, "New");
    this.editor.replace(emptyPlan(), false);
    message(this.fileMsg, "");
  }
}
