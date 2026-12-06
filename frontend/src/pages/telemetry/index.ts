// The Telemetry page: the boat's state as it reports it, the link, the session log, notes.
// Every value keeps the last thing the boat sent, greyed with its age when no data comes.

import type { Connection } from "../../api/connection";
import { ARM_ARMED, telPos } from "../../api/protocol";
import { formatAge, isLive, telAge } from "../../state/stale";
import type { AppState, Store } from "../../state/store";
import { h, setClass, setEnabled, setText } from "../../ui/dom";
import { fmtClock, fmtDuration, fmtHeading } from "../../ui/format";
import { help } from "../../ui/help";
import { sidePanes } from "../../ui/panes";
import { saysBadge } from "../../ui/says";
import { Tile } from "../../ui/tile";
import type { Page } from "../page";
import { LogView } from "./logview";

/** The app's session with the boat (PROTOCOL.md section 4): signed in or not. */
function sessionText(st: AppState): string {
  if (!st.linkConnected) return "--";
  switch (st.session.state) {
    case "ready": return st.hello?.key === false ? "open (no key)" : "signed in";
    case "starting": return "signing in…";
    case "failed": return "failed: " + (st.session.why ?? "no answer");
    default: return "--";
  }
}

function row(label: string, value: HTMLElement): HTMLElement {
  return h("div", { class: "kv" }, h("span", { class: "k" }, label), value);
}

export class TelemetryPage implements Page {
  readonly el: HTMLElement;
  private banner: HTMLElement;
  private bannerTitle = h("span", { class: "title" });
  private bannerText = h("span", { class: "text" });
  private staleTag = h("span", { class: "stale-tag" }, "STALE");

  private arm = new Tile("ARM STATE");
  private mode = new Tile("MODE");
  private next = new Tile("NEXT");
  private speed = new Tile("SPEED", "m/s", "c-green");
  private heading = new Tile("HEADING", "°", "c-yellow");
  private battery = new Tile("BATTERY", "%", "c-cyan");
  private position = new Tile("POSITION");
  private gps = new Tile("GPS");
  private samples = new Tile("SAMPLES");
  private sd = new Tile("SD CARD");
  private clock = new Tile("CLOCK");
  private sample = new Tile("SAMPLE");
  private says = new Tile("BOAT SAYS");
  private signal = new Tile("SIGNAL", "%");

  private linkKind = h("span");
  private boat = h("span");
  private firmware = h("span");
  private proto = h("span");
  private session = h("span");
  private since = h("span");
  private counts = h("span");
  private logFile = h("span", { class: "file" });

  private noteText: HTMLTextAreaElement;
  private noteBtn: HTMLButtonElement;
  private labelInput: HTMLInputElement;
  private labelBtn: HTMLButtonElement;
  private labelNow = h("span", { class: "mono" });
  private noteMsg = h("div", { class: "msg-line" });

  private log = new LogView();
  private state: AppState;
  private visible = false;

  constructor(store: Store, private connection: Connection) {
    this.state = store.state;
    this.banner = h("div", { class: "oor-banner", hidden: true },
      h("span", { class: "icon" }, "⚠"), this.bannerTitle, this.bannerText,
      help("Out of Bluetooth range the app cannot reach the boat, E-STOP included. An armed boat keeps going on its own and logs to its SD card; the geofence and the end of the mission are the boat's own. The app reconnects by itself."),
      h("span", { class: "retry" }, "reconnecting…"));

    this.noteText = h("textarea", { class: "input", rows: 3, placeholder: "e.g. lost sight behind the island", oninput: () => this.renderNotes() });
    this.noteBtn = h("button", { class: "btn", type: "button", onclick: () => this.addNote() }, "Add note");
    this.labelInput = h("input", { class: "input", type: "text", maxlength: 80, placeholder: "e.g. site 3",
      oninput: () => this.renderNotes(), onkeydown: (e: Event) => { if ((e as KeyboardEvent).key === "Enter") this.setLabel(); } });
    this.labelBtn = h("button", { class: "btn", type: "button", onclick: () => this.setLabel() }, "Set label");

    const tiles = [this.arm, this.mode, this.next, this.samples, this.speed, this.heading, this.battery, this.gps, this.position, this.sd, this.clock];
    this.position.el.classList.add("span2");
    const statePanel = h("section", { class: "panel" },
      h("div", { class: "caption" }, h("h2", {}, "Boat state", help("As the boat reports it, every 0.5 s. Grey with its age when no data came for 3 s. Samples: since the last start. Clock: where the boat's time comes from (GPS, the app, or time since start-up).")),
        h("div", { class: "right" }, this.staleTag)),
      h("div", { class: "body" },
        h("div", { class: "tiles4" }, ...tiles.map((t) => t.el)),
        h("fieldset", { class: "group" },
          h("legend", {}, "Latest sample", help("The boat's newest final answer (Sensor page for the details). Signal: the boat's cyanobacteria signal against its threshold.")),
          h("div", { class: "tiles3" }, this.sample.el, this.says.el, this.signal.el))));
    const logPanel = h("section", { class: "panel grow" },
      h("div", { class: "caption" }, h("h2", {}, "Session log", help("Every message to and from the boat, unchanged, as written to the log file (status bar). The newest 1000 lines are kept here.")),
        h("div", { class: "right" }, this.log.filters)),
      h("div", { class: "body grow" }, this.log.el));

    const linkPanel = h("section", { class: "panel" },
      h("div", { class: "caption" }, h("h2", {}, "Link")),
      h("div", { class: "body kvs" },
        row("Link", this.linkKind), row("Boat", this.boat), row("Firmware", this.firmware), row("Protocol", this.proto), row("Session", this.session),
        row("Connected", this.since), row("Messages", this.counts), row("Log file", this.logFile)));
    const notePanel = h("section", { class: "panel" },
      h("div", { class: "caption" }, h("h2", {}, "Note", help("Notes go into the session log with the time, as evidence for the report. Never sent to the boat."))),
      h("div", { class: "body" }, this.noteText, this.noteBtn,
        h("fieldset", { class: "group" },
          h("legend", {}, "Sample label", help("Written in front of every log line from now on, so the log says which site or sample the data belongs to. Never sent to the boat.")),
          h("div", { class: "row" }, h("span", { class: "note" }, "Now:"), this.labelNow),
          h("div", { class: "row" }, this.labelInput, this.labelBtn)),
        this.noteMsg));

    const grid = h("div", { class: "tele-grid" });
    const bars = sidePanes(grid, { key: "boatcompanion.panes.telemetry", right: 290, middle: 700 });
    grid.append(h("div", { class: "col" }, statePanel, logPanel), bars.right!, h("div", { class: "col" }, linkPanel, notePanel));
    this.el = h("div", { class: "telemetry" }, this.banner, grid);

    store.subscribe((state) => {
      this.state = state;
      this.log.update(state.messages);
      if (this.visible) this.render(Date.now());
    });
  }

  show(): void {
    this.visible = true;
    this.render(Date.now());
    this.log.render(true);
  }

  hide(): void {
    this.visible = false;
  }

  tick(now: number): void {
    this.render(now);
  }

  private render(now: number): void {
    const st = this.state;
    const tel = st.tel;
    const live = isLive(st, now);
    const age = telAge(st, now);
    const ageText = age === null ? "" : formatAge(age);

    // Banner: why the values are old
    const armed = tel?.arm === ARM_ARMED;
    this.banner.hidden = live;
    if (st.socket !== "open") {
      setText(this.bannerTitle, "APP OFFLINE");
      setText(this.bannerText, "the app's backend is not running");
    } else if (!tel) {
      setText(this.bannerTitle, st.linkConnected ? "NO DATA YET" : "NO BOAT");
      setText(this.bannerText, st.linkConnected ? "waiting for the boat's telemetry" : "not connected");
    } else {
      setText(this.bannerTitle, `${st.linkConnected ? "NO DATA" : "OUT OF RANGE"} · ${ageText}`);
      setText(this.bannerText, armed ? "Boat keeps going · E-STOP can't reach it" : "E-STOP can't reach it");
    }
    setClass(this.banner, "armed", armed);
    this.staleTag.hidden = live || !tel;

    // Boat state tiles
    const route = st.boatRoute && tel && st.boatRoute.id === tel.route ? st.boatRoute : null;
    const total = route ? route.wp.length + 1 : 0;
    this.arm.set(tel ? tel.arm.toUpperCase() : "--");
    setClass(this.arm.value, "c-yellow", armed);
    this.mode.set(tel ? tel.mode.toUpperCase() : "--");
    if (!tel || tel.wp < 0) this.next.set("--");
    else if (route && tel.wp >= route.wp.length) this.next.set("END");
    else this.next.set(`WP ${tel.wp + 1}`, "", total ? `/${total}` : "");
    this.speed.set(typeof tel?.spd === "number" ? tel.spd.toFixed(1) : "--");
    this.heading.set(typeof tel?.hdg === "number" ? fmtHeading(tel.hdg) : "---");
    this.battery.set(typeof tel?.bat === "number" ? String(Math.round(tel.bat)) : "--");
    const pos = telPos(tel);
    this.position.set(pos ? pos[0].toFixed(6) : "--", pos ? `${pos[1].toFixed(6)} E` : tel ? "no position yet" : "", pos ? "N" : "");
    this.gps.set(tel ? (tel.fix ? "FIX" : "NO FIX") : "--");
    setClass(this.gps.value, "c-orange", !!tel && !tel.fix);
    this.samples.set(typeof tel?.smp === "number" ? String(tel.smp) : "--");
    this.sd.set(tel?.sd === undefined ? "--" : tel.sd ? "OK" : "FAIL");
    setClass(this.sd.value, "c-orange", tel?.sd === false);
    this.clock.set(tel?.clock ? tel.clock.toUpperCase() : "--");
    setClass(this.clock.value, "c-orange", tel?.clock === "boot");
    for (const t of [this.arm, this.mode, this.next, this.samples, this.speed, this.heading, this.battery, this.gps, this.sd, this.clock]) t.stale(!!tel && !live, ageText);
    this.position.stale(!!tel && !live); // its sub line is the longitude

    // Latest sample (the boat's newest final answer)
    const smp = st.sensor.samples[0];
    this.sample.set(smp ? `#${smp.n}` : "--", smp ? fmtClock(smp.ms) : "no samples yet");
    this.says.setNode(smp?.says ?? "", () => (smp ? saysBadge(smp.says) : document.createTextNode("--")), smp?.text ?? "");
    const sig = smp?.cyano;
    const min = smp?.cyano_min;
    this.signal.set(typeof sig === "number" ? String(sig) : "--", typeof min === "number" ? `threshold ${min} %` : "");

    // Link
    setText(this.linkKind, `${(st.linkKind ?? "?").toUpperCase()} · ${st.linkConnected ? "connected" : "not connected"}`);
    setText(this.boat, st.hello?.boat ?? "--");
    setText(this.firmware, st.hello ? `${st.hello.fw ?? "?"} · ${st.hello.board ?? "?"}` : "--");
    const boatProto = st.hello?.proto;
    setText(this.proto, boatProto && boatProto !== st.proto ? `boat ${boatProto} ≠ app ${st.proto}` : String(st.proto));
    setClass(this.proto, "warn-text", !!boatProto && boatProto !== st.proto);
    setText(this.session, sessionText(st));
    setClass(this.session, "warn-text", st.session.state === "failed");
    setText(this.since, st.linkSincePcMs !== null ? `${fmtClock(st.linkSincePcMs)} · ${fmtDuration(now - st.linkSincePcMs)}` : "--");
    setText(this.counts, `RX ${st.rx} · TX ${st.tx} · bad ${st.bad}`);
    setText(this.logFile, st.logFile ? st.logFile.split(/[\\/]/).pop()! : "none");
    this.logFile.title = st.logFile ?? "";

    this.renderNotes();
    if (this.visible) this.log.render();
  }

  private renderNotes(): void {
    const open = this.state.socket === "open";
    setEnabled(this.noteBtn, open && this.noteText.value.trim() !== "", open ? "type a note first" : "the app has no connection to its backend");
    setEnabled(this.labelBtn, open && this.labelInput.value.trim() !== "", open ? "type a label first" : "the app has no connection to its backend");
    setText(this.labelNow, this.state.label);
  }

  private addNote(): void {
    const text = this.noteText.value.trim();
    if (!text || !this.connection.note(text)) return;
    this.noteText.value = "";
    this.showMsg(`Note added ${fmtClock(Date.now())}`);
    this.renderNotes();
  }

  private setLabel(): void {
    const text = this.labelInput.value.trim();
    if (!text || !this.connection.label(text)) return;
    this.labelInput.value = "";
    this.showMsg(`Label set ${fmtClock(Date.now())}`);
    this.renderNotes();
  }

  private showMsg(text: string): void {
    setText(this.noteMsg, text);
    this.noteMsg.className = "msg-line good";
  }
}
