// Live view side panel: boat state, compass, ARM / START… / DISARM, newest messages.
// Values are the boat's; greyed out when older than 3 s.

import type { Connection } from "../../api/connection";
import { type LatLon, ARM_ARMED, CMD_ARM, CMD_DISARM, MODE_MISSION, telPos, whyText } from "../../api/protocol";
import { bearing, distance } from "../../route/geo";
import { matchesBoatRoute, routeOnBoat } from "../../route/model";
import { armButton, disarmButton, missionOutcome, startButton } from "../../state/rules";
import { isLive } from "../../state/stale";
import type { AppState } from "../../state/store";
import { h, s, setClass, setEnabled, setText } from "../../ui/dom";
import { fmtClock, fmtDistance, fmtDuration, fmtHeading } from "../../ui/format";
import { help } from "../../ui/help";
import { saysBadge } from "../../ui/says";
import type { Editor } from "./editor";
import { NoFixBox } from "./nofix";
import { BoatSettings } from "../../ui/boatsettings";

export interface StartDetails {
  name: string;
  waypoints: number | null;
  fence: number | null;
  points: LatLon[] | null;
}

interface Readout {
  el: HTMLElement;
  label: HTMLElement;
  value: HTMLElement;
  unit: HTMLElement;
}

function readout(label: string, unit = "", cls = ""): Readout {
  const l = h("span", { class: "label" }, label);
  const value = h("span", { class: `value ${cls}`.trim() }, "--");
  const u = h("span", { class: "unit" }, unit);
  return { el: h("div", { class: "readout" }, l, h("div", {}, value, u)), label: l, value, unit: u };
}

/** A compass card: N up, the boat's heading as a yellow arrow, the bearing to the next
 *  waypoint as a purple mark on the ring. */
class Compass {
  readonly el: SVGSVGElement;
  private arrow: SVGGElement;
  private mark: SVGGElement;

  constructor() {
    const ticks: SVGElement[] = [];
    for (let d = 0; d < 360; d += 10) {
      const long = d % 30 === 0;
      ticks.push(s("line", { x1: 0, y1: -80, x2: 0, y2: long ? -70 : -75, stroke: long ? "#E8ECF0" : "#66737F", "stroke-width": long ? 2 : 1, transform: `rotate(${d})` }));
    }
    const letters = (["N", "E", "S", "W"] as const).map((t, i) =>
      s("text", { x: 0, y: -55, "text-anchor": "middle", "dominant-baseline": "middle", fill: t === "N" ? "#FFC933" : "#9AA6B2", "font-size": 15, transform: `rotate(${i * 90}) ` }, t));
    this.mark = s("g", {}, s("path", { d: "M0,-82 L-7,-94 L7,-94 Z", fill: "#C77DFF", stroke: "#000" }));
    this.arrow = s("g", {}, s("path", { d: "M0,-46 L13,26 L0,16 L-13,26 Z", fill: "#FFC933", stroke: "#000", "stroke-width": 2, "stroke-linejoin": "round" }));
    this.el = s("svg", { class: "compass", viewBox: "-100 -100 200 200", role: "img", "aria-label": "Compass" },
      s("circle", { r: 82, fill: "#080B0E", stroke: "#000", "stroke-width": 2 }),
      s("circle", { r: 82, fill: "none", stroke: "#39444F" }),
      ...ticks, ...letters, this.mark, this.arrow);
  }

  update(heading: number | null, toTarget: number | null, stale: boolean): void {
    this.arrow.setAttribute("transform", `rotate(${heading ?? 0})`);
    this.arrow.style.display = heading === null ? "none" : "";
    this.arrow.firstElementChild!.setAttribute("fill", stale ? "#66737F" : "#FFC933");
    this.mark.setAttribute("transform", `rotate(${toTarget ?? 0})`);
    this.mark.style.display = toTarget === null ? "none" : "";
  }
}

export class LivePanel {
  readonly el: HTMLElement;
  private band: HTMLElement;
  private armText = h("span", { class: "arm" }, "--");
  private modeText = h("span", { class: "mode" });
  private wpText = h("span", { class: "wp" });
  private outcomeTitle = h("span", { class: "title" });
  private outcomeSub = h("span", { class: "sub" });
  private outcome = h("div", { class: "outcome", hidden: true }, this.outcomeTitle, this.outcomeSub);
  private lastOutcome = "";
  private planBtn: HTMLButtonElement;
  private compass = new Compass();
  private headingBig = h("div", { class: "heading-big" }, "---°");
  private bearingText = h("div", { class: "bearing" });
  private speed = readout("SPEED", "m/s", "c-green");
  private toWp = readout("TO WP", "", "c-green");
  private battery = readout("BATTERY", "%", "c-cyan");
  private time = readout("MISSION TIME");
  private fix = readout("GPS");
  private sd = readout("SD CARD");
  private noFix = new NoFixBox();
  private settings: BoatSettings;
  private position = h("div", { class: "note mono" });
  private armBtn: HTMLButtonElement;
  private startBtn: HTMLButtonElement;
  private disarmBtn: HTMLButtonElement;
  private cmdMsg = h("div", { class: "msg-line" });
  private log = h("div", { class: "listview log", style: "height: 104px" });
  private sample = h("div", { class: "row sample-line" }, h("span", { class: "note" }, "–"));
  private sampleKey = "";
  private busy = false;
  private lastLogKey = "";
  private lastArm: string | undefined;

  constructor(private editor: Editor, private connection: Connection, onSwitchView: () => void, private openStart: () => void, simSpeed: HTMLElement) {
    this.band = h("div", { class: "band" }, this.armText, this.modeText, this.wpText);
    this.settings = new BoatSettings(connection);
    this.armBtn = h("button", { class: "btn big arm", type: "button", onclick: () => void this.send(CMD_ARM, "Arm") }, "ARM");
    this.startBtn = h("button", { class: "btn big go", type: "button", onclick: () => this.openStart() }, "START…");
    this.disarmBtn = h("button", { class: "btn big stop", type: "button", onclick: () => void this.send(CMD_DISARM, "Disarm") }, "DISARM");
    for (const r of [this.speed, this.toWp, this.battery, this.time, this.fix, this.sd]) r.el.classList.add("small");

    this.el = h("section", { class: "panel" },
      h("div", { class: "caption" }, h("h2", {}, "Live"),
        h("div", { class: "right" },
          this.planBtn = h("button", { class: "mini", type: "button", onclick: onSwitchView, title: "Back to planning (the boat is not affected)" }, "⇄ Plan view"))),
      h("div", { class: "body" },
        this.band,
        this.outcome,
        h("div", { class: "instrument" }, this.compass.el,
          h("div", { style: "display: flex; flex-direction: column; gap: 6px" },
            h("span", { class: "label" }, "HEADING"), this.headingBig, this.bearingText, this.position)),
        h("div", { class: "grid2" }, this.speed.el, this.toWp.el, this.battery.el, this.time.el),
        h("div", { class: "grid2" }, this.fix.el, this.sd.el),
        h("fieldset", { class: "group" },
          h("legend", {}, "Boat", help("ARM: one click (route must be on the boat, SD card working, GPS fix inside the geofence). START asks once, then the boat drives the route on its own, also out of Bluetooth range. DISARM stops it at once. E-STOP (top right) works on every page.")),
          h("div", { class: "grid3" }, this.armBtn, this.startBtn, this.disarmBtn),
          this.noFix.el,
          this.cmdMsg),
        this.settings.el,
        simSpeed,
        h("fieldset", { class: "group" },
          h("legend", {}, "Latest sample", help("The boat's newest answer. It samples on its own during a mission; details on the Sensor page.")),
          this.sample),
        h("fieldset", { class: "group" }, h("legend", {}, "Messages"), this.log)));
  }

  render(state: AppState, now: number): void {
    const tel = state.tel;
    const live = isLive(state, now);
    const armed = tel?.arm === ARM_ARMED;
    const route = routeOnBoat(state.boatRoute, tel ? tel.route : undefined, this.editor.plan);
    // A command's answer belongs to the state it was given in: clear it when the arm state changes.
    if (tel?.arm !== this.lastArm) {
      if (this.lastArm !== undefined) this.showResult("");
      this.lastArm = tel?.arm;
    }

    // Arm band
    setText(this.armText, tel ? tel.arm.toUpperCase() : "NO DATA");
    setText(this.modeText, tel ? tel.mode.toUpperCase() + (armed && !tel.fix ? " · NO GPS FIX" : "") : "");
    setClass(this.band, "armed", armed);
    setClass(this.band, "stale", !live);
    const total = route ? route.wp.length + 1 : 0; // waypoints + end
    setText(this.wpText, tel && tel.wp >= 0 && total ? `WP ${tel.wp + 1}/${total}` : "");

    // How the mission ended: stays until the boat is armed again; pulses when it appears.
    const out = missionOutcome(state);
    this.outcome.hidden = !out;
    if (out) {
      setText(this.outcomeTitle, out.title);
      setText(this.outcomeSub, out.sub);
      for (const look of ["good", "warn", "bad"]) setClass(this.outcome, look, out.look === look);
      if (out.title !== this.lastOutcome) {
        this.outcome.classList.remove("pulse");
        void this.outcome.offsetWidth; // restart the animation
        this.outcome.classList.add("pulse");
      }
    }
    setClass(this.planBtn, "attn", !!out); // the mission is over: point the way back
    this.lastOutcome = out?.title ?? "";

    // Heading, target
    const target = route && tel && tel.wp >= 0 ? (tel.wp < route.wp.length ? route.wp[tel.wp] : route.end) : null;
    const targetName = route && tel && tel.wp >= 0 ? (tel.wp < route.wp.length ? `WP ${tel.wp + 1}` : "END") : "";
    const here = telPos(tel);
    const toTarget = here && target ? bearing(here, target) : null;
    const hdg = tel?.hdg ?? null;
    this.compass.update(hdg, toTarget, !live);
    setText(this.headingBig, hdg !== null ? `${fmtHeading(hdg)}°` : "---°");
    this.headingBig.style.color = live ? "" : "var(--dim)";
    setText(this.bearingText, toTarget === null ? "" : `${targetName} at ${fmtHeading(toTarget)}°`);
    setText(this.position, here ? `${here[0].toFixed(6)}, ${here[1].toFixed(6)}` : "");

    // Readouts
    setText(this.speed.value, typeof tel?.spd === "number" ? tel.spd.toFixed(1) : "--");
    setText(this.toWp.label, targetName ? `TO ${targetName}` : "TO WP");
    setText(this.toWp.value, here && target ? fmtDistance(distance(here, target)) : "--");
    setText(this.battery.value, typeof tel?.bat === "number" ? String(Math.round(tel.bat)) : "--");
    setText(this.time.value, state.missionStartPcMs !== null && tel?.mode === MODE_MISSION ? fmtDuration(now - state.missionStartPcMs) : "--:--");
    setText(this.fix.value, tel ? (tel.fix ? "FIX" : "NO FIX") : "--");
    this.fix.value.className = `value ${tel && !tel.fix ? "c-orange" : "c-green"}`;
    setText(this.sd.value, tel?.sd === undefined ? "--" : tel.sd ? "OK" : "FAULT");
    this.sd.value.className = `value ${tel?.sd === false ? "c-orange" : "c-green"}`;
    for (const r of [this.speed, this.toWp, this.battery, this.time, this.fix, this.sd]) setClass(r.el, "stale", !live);

    // Buttons. In the Live view Arm needs the route the backend put on the boat (any plan).
    const routeKnown = !!tel?.route && state.boatRoute?.id === tel.route;
    const a = armButton(state, now, routeKnown);
    setEnabled(this.armBtn, a.enabled && !this.busy, a.reason);
    this.noFix.render(state, now);
    this.settings.render(state);
    const st = startButton(state, now);
    setEnabled(this.startBtn, st.enabled, st.reason);
    const d = disarmButton(state);
    setEnabled(this.disarmBtn, d.enabled, d.reason); // never blocked by a pending command

    // Latest sample: the boat's newest final answer
    const smp = state.sensor.samples[0];
    const sk = smp ? `${smp.n}|${smp.ms}` : "";
    if (sk !== this.sampleKey) {
      this.sampleKey = sk;
      this.sample.replaceChildren(...(smp
        ? [saysBadge(smp.says), h("span", { class: "note" }, smp.text), h("span", { class: "note mono right" }, `#${smp.n} · ${fmtClock(smp.ms)}`)]
        : [h("span", { class: "note" }, "–")]));
    }

    // Messages: the newest five lines
    const last = state.messages.slice(-5);
    const key = `${state.messages.length}|${last[last.length - 1]?.pcMs ?? 0}`;
    if (key !== this.lastLogKey) {
      this.lastLogKey = key;
      this.log.replaceChildren(...last.map((m) =>
        h("div", {}, h("span", { class: "note" }, fmtClock(m.pcMs) + " "), h("span", { class: `k-${m.kind}` }, m.kind.padEnd(5, " ")), m.text)));
    }
  }

  /** Arm / Disarm. Success shows in the boat's state; refusals are written here. */
  private async send(cmd: typeof CMD_ARM | typeof CMD_DISARM, what: string): Promise<void> {
    if (cmd === CMD_ARM) this.busy = true;
    this.showResult("");
    const r = await this.connection.command(cmd, cmd === CMD_ARM ? this.noFix.armArgs() : undefined);
    this.busy = false;
    if (cmd === CMD_ARM) this.noFix.answer(r.ok, r.why);
    if (!r.ok) this.showResult((r.notSent ? `${what} not sent: ` : `${what} refused: `) + whyText(r.why), true);
  }

  /** Also used by the Start dialog to report the answer to START. */
  showResult(text: string, bad = false): void {
    setText(this.cmdMsg, text);
    this.cmdMsg.className = `msg-line ${bad ? "bad" : text ? "good" : ""}`.trim();
  }

  /** What the Start dialog shows: the route on the boat. Counts are null when this app did
   *  not upload it (e.g. the app was restarted): the dialog then says so. */
  startDetails(state: AppState): StartDetails {
    const id = state.tel?.route ?? "?";
    const route = state.boatRoute && state.boatRoute.id === id ? state.boatRoute : null;
    if (!route) return { name: id, waypoints: null, fence: null, points: null };
    const name = matchesBoatRoute(this.editor.plan, route) ? `${this.editor.plan.name} (${route.id})` : route.id;
    return { name, waypoints: route.wp.length, fence: route.fence.length, points: [route.start, ...route.wp, route.end] };
  }
}
