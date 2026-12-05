// The Sensor page: calibrate and diagnose the bacteria sensor on the boat.
// Commands go to the boat, which may refuse them (shown inline). Everything shown is the
// boat's own data: readings, its answer per sample and per run, its calibration.

import type { Connection } from "../../api/connection";
import {
  CAL_DUTIES,
  CMD_S_ABORT,
  CMD_S_CAL,
  CMD_S_GET,
  CMD_S_LED,
  CMD_S_READ,
  CMD_S_SET,
  CMD_S_TEST,
  GAINS,
  whyText,
  type SensorCommand,
} from "../../api/protocol";
import { sensorButtons, type SensorAction } from "../../state/rules";
import { calProgress } from "../../state/sensor";
import { formatAge, isLive, telAge } from "../../state/stale";
import type { AppState, Store } from "../../state/store";
import { h, setClass, setEnabled, setText } from "../../ui/dom";
import { fmtClock } from "../../ui/format";
import { help } from "../../ui/help";
import { sidePanes } from "../../ui/panes";
import { saysBadge } from "../../ui/says";
import { Tile } from "../../ui/tile";
import type { Page } from "../page";
import { CalGrid } from "./calgrid";
import { ChannelChart } from "./chart";

const LED_NAMES = { blue: "Blue", amber: "Amber", off: "Off" } as const;

function select(values: (string | number)[], format: (v: string | number) => string, onchange: (v: string) => void): HTMLSelectElement {
  const el = h("select", { class: "input" }, ...values.map((v) => h("option", { value: String(v) }, format(v))));
  el.addEventListener("change", () => onchange(el.value));
  return el;
}

function panel(title: string, tip: string | null, ...body: (Node | null)[]): { el: HTMLElement; right: HTMLElement } {
  const right = h("div", { class: "right" });
  const el = h("section", { class: "panel" },
    h("div", { class: "caption" }, h("h2", {}, title, tip ? help(tip) : null), right),
    h("div", { class: "body" }, ...body));
  return { el, right };
}

export class SensorPage implements Page {
  readonly el: HTMLElement;
  private state: AppState;
  private visible = false;

  private ledBtns: Record<keyof typeof LED_NAMES, HTMLButtonElement>;
  private readBtn: HTMLButtonElement;
  private testBtn: HTMLButtonElement;
  private abortBtn: HTMLButtonElement;
  private calBtn: HTMLButtonElement;
  private getBtn: HTMLButtonElement;
  private gain: HTMLSelectElement;
  private dutyBlue: HTMLSelectElement;
  private dutyAmber: HTMLSelectElement;
  private progress = h("div", { class: "progress" }, h("div", { class: "fill" }));
  private progressText = h("div", { class: "note" });
  private result = h("div", { class: "refusal", hidden: true });

  private sensorTile = new Tile("SENSOR");
  private ledTile = new Tile("LED");
  private gainTile = new Tile("GAIN");
  private calTile = new Tile("CAL");
  private chart = new ChannelChart();
  private chartTitle = h("span", {}, "AS7341");
  private chartMeta = h("span");
  private tableBtn: HTMLButtonElement;

  private runsBody = h("tbody");
  private runsMeta = h("span");
  private samplesBody = h("tbody");
  private samplesKey = "";

  private saysBig = h("div", { class: "says-big" });
  private saysLabel = h("div", { class: "says-label" });
  private saysMeta = h("div", { class: "note mono" });
  private why = h("div", { class: "kvs why" });
  private votes = h("div", { class: "note mono" });
  private detectKey = "";

  private calState = h("span");
  private calLabel = h("div", { class: "note" });
  private grid = new CalGrid();

  constructor(store: Store, private connection: Connection) {
    this.state = store.state;
    const cmd = (t: SensorCommand, what: string, args?: Record<string, string | number>) => void this.send(t, what, args);

    this.ledBtns = {
      blue: h("button", { class: "btn", type: "button", onclick: () => cmd(CMD_S_LED, "LED blue", { led: "blue" }) }, "Blue"),
      amber: h("button", { class: "btn", type: "button", onclick: () => cmd(CMD_S_LED, "LED amber", { led: "amber" }) }, "Amber"),
      off: h("button", { class: "btn", type: "button", onclick: () => cmd(CMD_S_LED, "LED off", { led: "off" }) }, "Off"),
    };
    this.readBtn = h("button", { class: "btn", type: "button", onclick: () => cmd(CMD_S_READ, "Single reading") }, "Single");
    this.testBtn = h("button", { class: "btn", type: "button", onclick: () => cmd(CMD_S_TEST, "Test run") }, "Test run");
    this.abortBtn = h("button", { class: "btn small stop", type: "button", onclick: () => cmd(CMD_S_ABORT, "Abort") }, "Abort");
    this.calBtn = h("button", { class: "btn purple", type: "button", onclick: () => cmd(CMD_S_CAL, "Calibration") }, "Calibrate");
    this.getBtn = h("button", { class: "mini", type: "button", onclick: () => cmd(CMD_S_GET, "Get calibration"), title: "Ask the boat for its calibration points again" }, "Get from boat");
    this.gain = select(GAINS, String, (v) => cmd(CMD_S_SET, "Gain", { gain: v }));
    this.dutyBlue = select([0, ...CAL_DUTIES], (v) => `${v} %`, (v) => cmd(CMD_S_SET, "Blue power", { duty_blue: Number(v) }));
    this.dutyAmber = select([0, ...CAL_DUTIES], (v) => `${v} %`, (v) => cmd(CMD_S_SET, "Amber power", { duty_amber: Number(v) }));
    this.tableBtn = h("button", { class: "mini", type: "button", onclick: () => setText(this.tableBtn, this.chart.toggleTable() ? "Chart" : "Table") }, "Table");

    const commands = panel("Commands", null,
      h("fieldset", { class: "group" }, h("legend", {}, "LED test", help("Turns an LED bank on to check it lights. Never both at once.")),
        h("div", { class: "grid3" }, this.ledBtns.blue, this.ledBtns.amber, this.ledBtns.off)),
      h("fieldset", { class: "group" }, h("legend", {}, "Measure", help("Single: one reading with the LED as it is. Test run: dark, blue, dark, amber, then the boat's answer; if it says cyanobacteria or uncertain, it checks again at other LED powers by itself (about 17 s).")),
        h("div", { class: "grid2" }, this.readBtn, this.testBtn), this.abortBtn),
      h("fieldset", { class: "group" }, h("legend", {}, "Calibration", help("Put the sensor in clean water first. The boat measures every gain and LED power (15–20 min on the real sensor). A failed calibration does not replace the stored one.")),
        this.calBtn, this.progress, this.progressText),
      h("fieldset", { class: "group" }, h("legend", {}, "Settings", help("Gain of the AS7341 and the power of each LED bank, used by readings and test runs.")),
        h("div", { class: "form2" }, h("label", {}, "Gain"), this.gain, h("label", {}, "Blue power"), this.dutyBlue, h("label", {}, "Amber power"), this.dutyAmber)),
      this.result);

    const chartPanel = panel("", "The newest reading: each channel's raw count as a share of full scale. Saturation is the boat's flag. Hover a bar for its count.", this.chart.el);
    chartPanel.el.querySelector(".caption h2")!.prepend(this.chartTitle);
    chartPanel.right.append(this.chartMeta, this.tableBtn);

    const runs = panel("Current test", "Each run of the newest test: the first at your settings, then the boat's confirmation runs at other LED powers. \"Run says\" is that run alone; the final answer is on the right.",
      h("div", { class: "listview", style: "max-height: 220px" }, h("table", {},
        h("thead", {}, h("tr", {}, ...["Run", "Pass", "Gain", "Blue / amber", "Saturated", "Run says"].map((t) => h("th", {}, t)))), this.runsBody)));
    runs.right.append(this.runsMeta);
    const samples = panel("Recent samples", "The boat's final answers, newest first, with where the boat was.",
      h("div", { class: "listview", style: "max-height: 260px" }, h("table", {},
        h("thead", {}, h("tr", {}, ...["#", "Time", "Position", "Boat says", "Signal"].map((t) => h("th", {}, t)))), this.samplesBody)));

    const says = panel("Boat says", "The boat's answer for the newest test, exactly as it sent it. The app does not judge sensor data.",
      this.saysBig, this.saysLabel, this.saysMeta,
      h("fieldset", { class: "group" }, h("legend", {}, "Why"), this.why, this.votes));
    const cal = panel("Calibration", "The boat's stored calibration: which gain / LED power settings it can use. The outlined cells are the current settings.",
      h("div", { class: "row" }, this.calState), this.calLabel, this.grid.el);
    cal.right.append(this.getBtn);

    this.el = h("div", { class: "sensor" });
    const bars = sidePanes(this.el, { key: "boatcompanion.panes.sensor", left: 220, right: 300, middle: 380 });
    this.el.append(
      h("div", { class: "col" }, commands.el), bars.left!,
      h("div", { class: "col" },
        h("div", { class: "tiles4" }, this.sensorTile.el, this.ledTile.el, this.gainTile.el, this.calTile.el),
        chartPanel.el, runs.el, samples.el), bars.right!,
      h("div", { class: "col" }, says.el, cal.el));

    store.subscribe((state) => {
      this.state = state;
      if (this.visible) this.render(Date.now());
    });
  }

  show(): void {
    this.visible = true;
    this.render(Date.now());
  }

  hide(): void {
    this.visible = false;
  }

  tick(now: number): void {
    this.render(now);
  }

  private render(now: number): void {
    const state = this.state;
    const sen = state.sensor;
    const st = sen.state;
    const live = isLive(state, now);
    const age = telAge(state, now);
    setClass(this.el, "stale", !live);

    // Buttons from the boat's reported state
    const b = sensorButtons(state, now);
    const enable = (btn: HTMLButtonElement, a: SensorAction) => setEnabled(btn, b[a].enabled, b[a].reason);
    for (const led of ["blue", "amber", "off"] as const) {
      enable(this.ledBtns[led], "led");
      setClass(this.ledBtns[led], "pressed", st?.led === led && !st.busy);
    }
    enable(this.readBtn, "read");
    enable(this.testBtn, "test");
    enable(this.abortBtn, "abort");
    enable(this.calBtn, "cal");
    enable(this.getBtn, "get");
    for (const sel of [this.gain, this.dutyBlue, this.dutyAmber]) sel.disabled = !b.set.enabled;
    this.gain.title = this.dutyBlue.title = this.dutyAmber.title = b.set.reason;
    if (st) {
      this.showValue(this.gain, st.gain);
      this.showValue(this.dutyBlue, String(st.duty.blue));
      this.showValue(this.dutyAmber, String(st.duty.amber));
    }

    const prog = calProgress(sen);
    this.progress.hidden = this.progressText.hidden = !prog;
    if (prog) {
      (this.progress.firstElementChild as HTMLElement).style.width = `${prog[0]}%`;
      setText(this.progressText, `${prog[0]} % · step ${prog[1]} / ${prog[2]}`);
    }

    // Tiles
    const stale = !live && age !== null ? formatAge(age) : "";
    this.sensorTile.set(st ? (st.sensor_ok ? "OK" : "FAULT") : "--", st?.busy ? (st.calibrating ? "calibrating" : "testing") : "");
    this.sensorTile.value.className = `value ${st ? (st.sensor_ok ? "c-green" : "c-orange") : ""}`;
    this.ledTile.set(st ? st.led.toUpperCase() : "--", st && st.led !== "off" ? `${st.duty[st.led as "blue" | "amber"] ?? 0} %` : "");
    this.ledTile.value.className = `value led-${st?.led ?? "off"}`;
    this.gainTile.set(st ? st.gain : "--", st ? `full scale ${st.fs}` : "");
    this.calTile.set(st ? (st.cal_match ? "VALID" : st.cal ? "NO POINT" : "NONE") : "--", st ? (st.cal && !st.cal_match ? "not for these settings" : "") : "");
    this.calTile.value.className = `value ${st ? (st.cal_match ? "c-green" : "c-orange") : ""}`;
    for (const t of [this.sensorTile, this.ledTile, this.gainTile, this.calTile]) t.stale(!live && !!st, stale);

    // Chart
    const r = sen.reading;
    this.chart.update(r, !live);
    setText(this.chartTitle, r ? `AS7341 · READING #${r.seq}` : "AS7341");
    setText(this.chartMeta, r ? `${r.gain} · ${r.led}${r.led !== "off" ? ` ${r.duty} %` : ""} · ${r.phase ?? r.src} · ${fmtClock(r.ms)}` : "");

    this.renderRuns();
    this.renderSays();
    this.renderSamples();

    // Calibration
    const cal = sen.cal;
    setText(this.calState, st ? (st.calibrating ? "CALIBRATING…" : st.cal_match ? "VALID for these settings" : st.cal ? "STORED · no point for these settings" : "NOT CALIBRATED") : "--");
    this.calState.className = `cal-state ${st?.cal_match ? "ok-text" : "warn-text"}`;
    setText(this.calLabel, cal ? `${cal.label}${cal.src === "run" ? "" : " (stored)"}` : "");
    this.grid.update(cal, sen.calPoints, st);
  }

  /** A select shows the boat's value unless the user is choosing. */
  private showValue(sel: HTMLSelectElement, value: string): void {
    if (document.activeElement === sel) return;
    if (![...sel.options].some((o) => o.value === value)) sel.append(h("option", { value }, sel === this.gain ? value : `${value} %`));
    sel.value = value;
  }

  private renderRuns(): void {
    const runs = this.state.sensor.runs;
    const last = runs[runs.length - 1];
    setText(this.runsMeta, last ? `run ${last.run} / ${last.runs}` : "");
    const key = JSON.stringify(runs);
    if (this.runsBody.dataset.key === key) return;
    this.runsBody.dataset.key = key;
    if (!runs.length) {
      this.runsBody.replaceChildren(h("tr", {}, h("td", { colspan: 6, class: "note" }, "No test yet")));
      return;
    }
    this.runsBody.replaceChildren(...runs.map((r) => h("tr", {},
      h("td", { class: "mono" }, `${r.run} / ${r.runs}`), h("td", { class: "mono" }, r.pass),
      h("td", { class: "mono" }, r.gain), h("td", { class: "mono" }, `${r.duty.blue} / ${r.duty.amber} %`),
      h("td", {}, r.sat ? "yes" : "no"),
      h("td", {}, r.says ? saysBadge(r.says) : h("span", { class: "note" }, "…"), r.reason ? h("span", { class: "note" }, " " + r.reason.replace(/_/g, " ")) : null))));
  }

  private renderSays(): void {
    const d = this.state.sensor.detect;
    const key = d ? `${d.test_seq}|${d.ms}|${d.state}` : "";
    if (key === this.detectKey) return;
    this.detectKey = key;
    if (!d) {
      this.saysBig.replaceChildren(h("span", { class: "note" }, "no data"));
      setText(this.saysLabel, "");
      setText(this.saysMeta, "");
      this.why.replaceChildren();
      setText(this.votes, "");
      return;
    }
    this.saysBig.replaceChildren(saysBadge(d.state));
    setText(this.saysLabel, d.label);
    setText(this.saysMeta, `test #${d.test_seq} · ${fmtClock(d.ms)}` + (d.lat !== undefined && d.lon !== undefined ? ` · ${d.lat.toFixed(5)}, ${d.lon.toFixed(5)}` : ""));
    // Shown as text, in the boat's order and words (bench protocol 2.7).
    this.why.replaceChildren(...Object.entries(d.why ?? {}).map(([k, v]) => h("div", { class: "kv" }, h("span", { class: "k" }, k), h("span", { class: "mono" }, String(v)))));
    setText(this.votes, d.votes ? "votes: " + Object.entries(d.votes).map(([k, v]) => `${k} ${v}`).join(" · ") : "");
  }

  private renderSamples(): void {
    const samples = this.state.sensor.samples;
    const key = samples.map((s) => `${s.test_seq}|${s.ms}`).join();
    if (key === this.samplesKey) return;
    this.samplesKey = key;
    if (!samples.length) {
      this.samplesBody.replaceChildren(h("tr", {}, h("td", { colspan: 5, class: "note" }, "No samples yet")));
      return;
    }
    this.samplesBody.replaceChildren(...samples.map((s) => h("tr", {},
      h("td", { class: "mono" }, `#${s.test_seq}`), h("td", { class: "mono" }, fmtClock(s.ms)),
      h("td", { class: "mono" }, s.lat !== undefined && s.lon !== undefined ? `${s.lat.toFixed(6)}, ${s.lon.toFixed(6)}` : "–"),
      h("td", {}, saysBadge(s.state)),
      h("td", { class: "mono" }, typeof s.why?.chl_amber === "number" ? `${s.why.chl_amber} %` : "–"))));
  }

  private async send(t: SensorCommand, what: string, args?: Record<string, string | number>): Promise<void> {
    this.showResult("");
    const r = await this.connection.command(t, args);
    if (!r.ok) this.showResult(`${r.notSent ? "Not sent" : "Refused"} · ${what} · ${whyText(r.why)} · ${fmtClock(Date.now())}`);
    this.render(Date.now()); // a refused setting goes back to the boat's value
  }

  private showResult(text: string): void {
    this.result.hidden = !text;
    setText(this.result, text);
  }
}
