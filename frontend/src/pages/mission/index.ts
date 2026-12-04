// The Mission page: the map plus either the Plan view (edit, check, save, upload, arm) or the
// Live view (the boat on its route, Start / Disarm). It switches to Live when the boat
// reports ARMED and never switches back by itself (PLAN.md 4.9); "⇄" switches by hand.

import type { Connection } from "../../api/connection";
import { CMD_START, whyText } from "../../api/protocol";
import { initialView, startButton, viewAfter, type MissionView } from "../../state/rules";
import type { AppState, Store } from "../../state/store";
import { h } from "../../ui/dom";
import type { Page } from "../page";
import { Editor } from "./editor";
import { LivePanel } from "./livepanel";
import { MissionMap } from "./mapview";
import { PlanPanel } from "./planpanel";
import { StartDialog } from "./startdialog";
import { WaypointTable } from "./wptable";

export class MissionPage implements Page {
  readonly el: HTMLElement;
  private editor = new Editor();
  private map: MissionMap;
  private plan: PlanPanel;
  private live: LivePanel;
  private table: WaypointTable;
  private dialog: StartDialog;
  private side: HTMLElement;
  private view: MissionView;
  private lastArm: string | null | undefined;
  private visible = false;
  private fitted = false;

  constructor(private store: Store, private connection: Connection) {
    const mapBox = h("div", { class: "mapbox" });
    this.table = new WaypointTable(this.editor);
    this.plan = new PlanPanel(this.editor, connection, () => this.setView("live"));
    this.live = new LivePanel(this.editor, connection, () => this.setView("plan"), () => this.openStart());
    this.dialog = new StartDialog(() => void this.start());
    this.side = h("div", { class: "side" });
    this.el = h("div", { class: "mission" },
      h("div", { class: "mapcol" }, mapBox, this.table.el),
      this.side,
      this.dialog.el);
    this.map = new MissionMap(mapBox, this.editor);
    this.editor.onChange(() => this.map.renderPlan());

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
    this.table.el.hidden = this.view !== "plan";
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

  private key(e: KeyboardEvent): void {
    if (!this.visible || this.view !== "plan") return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      this.editor.undo();
    }
  }
}
