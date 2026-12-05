// The Mission page: map + Plan view (edit, check, save, upload, arm) or Live view (start,
// disarm). Switches to Live when the boat reports ARMED, never back by itself (PLAN.md 4.9).
// Map, table and side panel are resizable and collapsible; kept in localStorage.

import type { Connection } from "../../api/connection";
import { CMD_START, whyText } from "../../api/protocol";
import { initialView, startButton, viewAfter, type MissionView } from "../../state/rules";
import type { AppState, Store } from "../../state/store";
import { h } from "../../ui/dom";
import { splitter } from "../../ui/splitter";
import type { Page } from "../page";
import { Editor } from "./editor";
import { LivePanel } from "./livepanel";
import { MissionMap, TOOLS } from "./mapview";
import { PlanPanel } from "./planpanel";
import { SimSpeed } from "./simspeed";
import { StartDialog } from "./startdialog";
import { WaypointTable } from "./wptable";

const LAYOUT_KEY = "boatcompanion.layout.v1";
const DEFAULT_LAYOUT = { side: 300, sideLive: 380, table: 140, sideHidden: false, tableHidden: false };
type Layout = typeof DEFAULT_LAYOUT;

function loadLayout(): Layout {
  try {
    return { ...DEFAULT_LAYOUT, ...(JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "{}") as Partial<Layout>) };
  } catch {
    return { ...DEFAULT_LAYOUT };
  }
}

/** A small button at the right of a panel's caption. */
function collapseButton(panel: HTMLElement, title: string, text: string, run: () => void): void {
  panel.querySelector(".caption .right")?.append(h("button", { class: "mini collapse", type: "button", title, onclick: run }, text));
}

function typing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
}

export class MissionPage implements Page {
  readonly el: HTMLElement;
  private editor = new Editor();
  private map: MissionMap;
  private plan: PlanPanel;
  private live: LivePanel;
  private table: WaypointTable;
  private dialog: StartDialog;
  private simSpeed: SimSpeed;
  private side: HTMLElement;
  private mapcol: HTMLElement;
  private splitY: HTMLElement;
  private sideStrip: HTMLButtonElement;
  private tableStrip: HTMLButtonElement;
  private layout = loadLayout();
  private view: MissionView;
  private lastArm: string | null | undefined;
  private visible = false;
  private fitted = false;

  constructor(private store: Store, private connection: Connection) {
    const mapBox = h("div", { class: "mapbox" });
    this.table = new WaypointTable(this.editor);
    this.plan = new PlanPanel(this.editor, connection, () => this.setView("live"));
    this.simSpeed = new SimSpeed(store);
    this.live = new LivePanel(this.editor, connection, () => this.setView("plan"), () => this.openStart(), this.simSpeed.el);
    this.dialog = new StartDialog(() => void this.start());
    this.side = h("div", { class: "side" });

    // Side panel width: in the Plan view it is right of the bar, in the Live view left of it.
    const sideKey = (): "side" | "sideLive" => (this.view === "live" ? "sideLive" : "side");
    const splitX = splitter({
      axis: "x",
      size: () => this.side.getBoundingClientRect().width,
      resize: (px) => this.resize({ [sideKey()]: px }),
      reset: () => this.resize({ [sideKey()]: DEFAULT_LAYOUT[sideKey()] }),
      sign: () => (this.view === "live" ? 1 : -1),
    });
    this.splitY = splitter({
      axis: "y",
      size: () => this.table.el.getBoundingClientRect().height,
      resize: (px) => this.resize({ table: px }),
      reset: () => this.resize({ table: DEFAULT_LAYOUT.table }),
      sign: () => -1,
    });
    // Collapse: a button in the caption, a thin strip to bring the panel back.
    // Only the Plan panel collapses; the Live panel holds DISARM and always stays.
    const showSide = (hidden: boolean) => this.resize({ sideHidden: hidden });
    const showTable = (hidden: boolean) => this.resize({ tableHidden: hidden });
    this.sideStrip = h("button", { type: "button", class: "strip x", title: "Show the Plan panel", onclick: () => showSide(false) }, "‹ PLAN");
    this.tableStrip = h("button", { type: "button", class: "strip y", title: "Show the waypoint table", onclick: () => showTable(false) }, "▴ WAYPOINTS");
    collapseButton(this.plan.el, "Hide the Plan panel", "»", () => showSide(true));
    collapseButton(this.table.el, "Hide the waypoint table", "▾", () => showTable(true));

    this.mapcol = h("div", { class: "mapcol" }, mapBox, this.splitY, this.table.el, this.tableStrip);
    this.el = h("div", { class: "mission" }, this.mapcol, splitX, this.side, this.sideStrip, this.dialog.el);
    this.map = new MissionMap(mapBox, this.editor);
    this.editor.onChange(() => this.map.renderPlan());
    this.applyLayout();

    this.lastArm = store.state.tel?.arm;
    this.view = initialView(this.lastArm);
    this.applyView();

    store.subscribe((state) => this.update(state));
    document.addEventListener("keydown", (e) => this.key(e));
  }

  show(): void {
    this.visible = true;
    // The map had no size while hidden.
    requestAnimationFrame(() => {
      this.map.map.invalidateSize();
      if (!this.fitted) {
        this.fitted = true;
        this.map.fit();
      }
    });
  }

  hide(): void {
    this.visible = false;
    this.dialog.close();
  }

  tick(now: number): void {
    this.render(this.store.state, now);
  }

  // ---------------------------------------------------------------- layout

  private resize(change: Partial<Layout>): void {
    const w = this.el.clientWidth;
    const hgt = this.mapcol.clientHeight;
    const next = { ...this.layout, ...change };
    // Keep at least 360 px of map beside the panel and 160 px above the table.
    for (const k of ["side", "sideLive"] as const) next[k] = Math.round(Math.max(280, Math.min(next[k], w - 360)));
    next.table = Math.round(Math.max(60, Math.min(next.table, hgt - 160)));
    this.layout = next;
    this.applyLayout();
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(next));
    } catch {
      // not kept; fine
    }
  }

  private applyLayout(): void {
    this.el.style.setProperty("--side-w", `${this.layout.side}px`);
    this.el.style.setProperty("--side-live-w", `${this.layout.sideLive}px`);
    this.el.style.setProperty("--table-h", `${this.layout.table}px`);
    this.el.classList.toggle("side-hidden", this.layout.sideHidden);
    this.el.classList.toggle("table-hidden", this.layout.tableHidden);
  }

  // ---------------------------------------------------------------- views

  private update(state: AppState): void {
    const arm = state.tel?.arm;
    const next = viewAfter(this.view, this.lastArm, arm);
    this.lastArm = arm;
    if (next !== this.view) {
      this.view = next;
      this.applyView();
    }
    this.render(state, Date.now());
  }

  private render(state: AppState, now: number): void {
    this.map.renderLive(state, now);
    if (this.view === "plan") this.plan.render(state, now);
    else this.live.render(state, now);
    this.simSpeed.render(state);
    // The dialog closes by itself when the boat can no longer start.
    if (this.dialog.isOpen && !startButton(state, now).enabled) this.dialog.close();
  }

  private setView(view: MissionView): void {
    if (view === this.view) return;
    this.view = view;
    this.applyView();
    this.render(this.store.state, Date.now());
  }

  private applyView(): void {
    this.el.classList.toggle("live", this.view === "live");
    this.side.replaceChildren(this.view === "plan" ? this.plan.el : this.live.el);
    this.table.el.hidden = this.splitY.hidden = this.view !== "plan";
    if (this.view === "live") this.editor.setTool(null);
    else queueMicrotask(() => this.store.clearTrack()); // not inside a store update
    this.map.setView(this.view);
    if (this.view === "plan") this.dialog.close();
  }

  private openStart(): void {
    const state = this.store.state;
    if (!startButton(state, Date.now()).enabled) return;
    this.dialog.open(this.live.startDetails(state));
  }

  private async start(): Promise<void> {
    // Checked again: the state may have changed while the dialog was open.
    if (!startButton(this.store.state, Date.now()).enabled) return;
    this.live.showResult("Starting…");
    const r = await this.connection.command(CMD_START);
    if (r.ok) this.live.showResult("Mission started");
    else this.live.showResult((r.notSent ? "Start not sent: " : "Start refused: ") + whyText(r.why), true);
  }

  // ---------------------------------------------------------------- keys (Plan view)

  private key(e: KeyboardEvent): void {
    if (!this.visible || this.view !== "plan" || typing(e.target) || this.dialog.isOpen) return;
    const ed = this.editor;
    const ctrl = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    let handled = true;
    if (ctrl && k === "z" && !e.shiftKey) ed.undo();
    else if (ctrl && (k === "y" || (k === "z" && e.shiftKey))) ed.redo();
    else if (ctrl || e.altKey) handled = false;
    else if (e.key === "Escape") {
      if (ed.tool) ed.setTool(null);
      else ed.select(null);
    } else if ((e.key === "Delete" || e.key === "Backspace") && ed.selected) {
      ed.remove(ed.selected);
    } else {
      const tool = TOOLS.find((t) => t.key.toLowerCase() === k);
      if (tool) ed.setTool(ed.tool === tool.tool ? null : tool.tool);
      else handled = false;
    }
    if (handled) e.preventDefault();
  }
}
