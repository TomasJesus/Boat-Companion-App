// The Sensor page: calibrate and diagnose the bacteria sensor on the boat.
// Commands go to the boat, which may refuse them (shown inline). Everything shown is the
// boat's own data: readings, its answer per sample and per run, its calibration.

import { failWord, type Connection } from "../../api/connection";
import {
  CMD_S_CAL,
  CMD_S_GET,
  CMD_S_LED,
  CMD_S_READ,
  CMD_S_SET,
  CMD_S_STOP,
  CMD_S_TEST,
  GAINS,
  gainName,
  POWERS,
  whyText,
  type Sample,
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
import { DEFAULT_SCALE, SCALES } from "./scale";

const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

const LED_NAMES = { blue: "Blue", amber: "Amber", off: "Off" } as const;
const SCALE_KEY = "boatcompanion.sensor.scale"; // the chart's display scale, kept between visits

function loadScale(): { key: string; log: boolean } {
  try {
    const v = JSON.parse(localStorage.getItem(SCALE_KEY) ?? "{}") as { key?: unknown; log?: unknown };
    return { key: typeof v.key === "string" ? v.key : DEFAULT_SCALE, log: v.log === true };
  } catch {
    return { key: DEFAULT_SCALE, log: false };
  }
}

function select(values: (string | number)[], format: (v: string | number) => string, onchange: (v: string) => void): HTMLSelectElement {
  const el = h("select", { class: "input" }, ...values.map((v) => h("option", { value: String(v) }, format(v))));
  el.addEventListener("change", () => onchange(el.value));
  return el;
}

/** A signal against its threshold, both as the boat sent them (percent). */
function signalText(sig: number | undefined, min: number | undefined): string {
  if (typeof sig !== "number") return "–";
  return typeof min === "number" ? `${sig} / ${min} %` : `${sig} %`;
}

/** The sample's fields as label / text pairs, in the protocol's order. */
function sampleDetails(s: Sample): [string, string][] {
  const out: [string, string][] = [];
  const add = (k: string, v: unknown, unit = "") => { if (v !== undefined && v !== null && v !== "") out.push([k, `${v}${unit}`]); };
  add("reason", s.reason);
  add("cyano signal", s.cyano, " %");
  add("cyano threshold", s.cyano_min, " %");
  add("algae signal", s.algae, " %");
  add("light back", s.back, " %");
  if (typeof s.runs === "number") out.push(["runs (cyano)", `${s.runs} (${s.runs_cyano ?? "?"})`]);
  if (typeof s.dur === "number") out.push(["duration", `${(s.dur / 1000).toFixed(1)} s`]);
  return out;
}

/** The stored calibration in a few words: usable points per LED, and the last calibration's result. */
function calText(cal: AppState["sensor"]["cal"]): string {
  if (!cal) return "";
  const usable = `usable points: blue ${cal.usable_b} / 110 · amber ${cal.usable_a} / 110`;
  if (cal.ok === undefined) return usable;
  return (cal.ok ? "Calibration passed and saved · " : "Calibration failed: the old one is kept · ") + usable;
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
  private stopBtn: HTMLButtonElement;
  private calBtn: HTMLButtonElement;
  private getBtn: HTMLButtonElement;
  private gain: HTMLSelectElement;
  private testPower: HTMLSelectElement;
  private ledPower: HTMLSelectElement; // power for the LED test buttons (kept in the app)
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
  private detectKey = "";

  private calState = h("span");
  private calLabel = h("div", { class: "note" });
  private grid = new CalGrid();

  constructor(store: Store, private connection: Connection) {
    this.state = store.state;
    const cmd = (t: SensorCommand, what: string, args?: Record<string, string | number>) => void this.send(t, what, args);
    this.ledPower = select(POWERS, (v) => `${v} %`, () => {});
    this.ledPower.value = "50";
    const led = (name: string) => cmd(CMD_S_LED, `LED ${name}`, { led: name, pct: name === "off" ? 0 : Number(this.ledPower.value) });

    this.ledBtns = {
      blue: h("button", { class: "btn", type: "button", onclick: () => led("blue") }, "Blue"),
      amber: h("button", { class: "btn", type: "button", onclick: () => led("amber") }, "Amber"),
      off: h("button", { class: "btn", type: "button", onclick: () => led("off") }, "Off"),
    };
    this.readBtn = h("button", { class: "btn", type: "button", onclick: () => cmd(CMD_S_READ, "Single reading") }, "Single");
    this.testBtn = h("button", { class: "btn", type: "button", onclick: () => cmd(CMD_S_TEST, "Test run") }, "Test run");
    this.stopBtn = h("button", { class: "btn small stop", type: "button", onclick: () => cmd(CMD_S_STOP, "Stop") }, "Stop");
    this.calBtn = h("button", { class: "btn purple", type: "button", onclick: () => cmd(CMD_S_CAL, "Calibration") }, "Calibrate");
    this.getBtn = h("button", { class: "mini", type: "button", onclick: () => cmd(CMD_S_GET, "Get calibration"), title: "Ask the boat for its calibration points again" }, "Get from boat");
    this.gain = select(GAINS.map((_, i) => i), (v) => gainName(Number(v)), (v) => cmd(CMD_S_SET, "Gain", { gain: Number(v) }));
    this.testPower = select(POWERS, (v) => `${v} %`, (v) => cmd(CMD_S_SET, "Test power", { pct: Number(v) }));
    this.tableBtn = h("button", { class: "mini", type: "button", onclick: () => setText(this.tableBtn, this.chart.toggleTable() ? "Chart" : "Table") }, "Table");

    const commands = panel("Commands", null,
      h("fieldset", { class: "group" }, h("legend", {}, "LED test", help("Turns an LED bank on at this power to check it lights. Never both at once.")),
        h("div", { class: "grid3" }, this.ledBtns.blue, this.ledBtns.amber, this.ledBtns.off),
        h("div", { class: "form2" }, h("label", {}, "Power"), this.ledPower)),
      h("fieldset", { class: "group" }, h("legend", {}, "Measure", help("Single: one reading with the LED as it is. Test run: dark, blue, dark, amber, then the boat's answer; if it says cyanobacteria or uncertain, it checks again at other LED powers by itself (about 17 s).")),
        h("div", { class: "grid2" }, this.readBtn, this.testBtn), this.stopBtn),
      h("fieldset", { class: "group" }, h("legend", {}, "Calibration", help("Put the sensor in clean water first. The boat measures every gain and LED power (about 30 min on the real sensor). Stop or a failed calibration keeps the stored one.")),
        this.calBtn, this.progress, this.progressText),
      h("fieldset", { class: "group" }, h("legend", {}, "Settings", help("Gain of the AS7341 and the LED power of a test's first run. The boat keeps them until it restarts.")),
        h("div", { class: "form2" }, h("label", {}, "Gain"), this.gain, h("label", {}, "Test power"), this.testPower)),
      this.result);

    // Display scale (like the bench rig): small readings can be zoomed; counts never change.
    const saved = loadScale();
    const scaleSel = h("select", { class: "input chart-scale", title: "Count at the top of the bars. Higher bars are clipped (arrow)." },
      ...SCALES.map((c) => h("option", { value: c.key }, c.label)));
    const logBox = h("input", { type: "checkbox" });
    scaleSel.value = SCALES.some((c) => c.key === saved.key) ? saved.key : DEFAULT_SCALE;
    logBox.checked = saved.log;
    const applyScale = () => {
      this.chart.setScale(scaleSel.value, logBox.checked);
      try { localStorage.setItem(SCALE_KEY, JSON.stringify({ key: scaleSel.value, log: logBox.checked })); } catch { /* private mode: not kept */ }
    };
    scaleSel.addEventListener("change", applyScale);
    logBox.addEventListener("change", applyScale);
    this.chart.setScale(scaleSel.value, logBox.checked);

    const chartPanel = panel("", "The newest reading: each channel's raw count. Scale sets the count at the top of the bars (full scale down to 1/256, or fit to the largest bar), Log spreads small values; both are display only. Bars above the top are clipped and get an arrow. Saturation is the boat's flag. Hover a bar for its count.", this.chart.el);
    chartPanel.el.querySelector(".caption h2")!.prepend(this.chartTitle);
    chartPanel.right.append(this.chartMeta, h("label", { class: "check chart-log", title: "Logarithmic bars: small counts become visible next to large ones" }, logBox, "Log"), scaleSel, this.tableBtn);

    const runs = panel("Current test", "Each run of the newest test: the first at your settings, then the boat's confirmation runs at other LED powers. \"Run says\" is that run alone; the final answer is on the right.",
      h("div", { class: "listview", style: "max-height: 220px" }, h("table", {},
        h("thead", {}, h("tr", {}, ...["Run", "Pass", "Gain", "Blue / amber", "Saturated", "Signal", "Run says"].map((t) => h("th", {}, t)))), this.runsBody)));
    runs.right.append(this.runsMeta);
    const samples = panel("Recent samples", "The boat's final answers, newest first, with where the boat was.",
      h("div", { class: "listview", style: "max-height: 260px" }, h("table", {},
        h("thead", {}, h("tr", {}, ...["#", "Time", "Position", "Boat says", "Signal"].map((t) => h("th", {}, t)))), this.samplesBody)));

    const says = panel("Boat says", "The boat's final answer for the newest test, exactly as it sent it. Signals and thresholds in percent. The app does not judge sensor data.",
      this.saysBig, this.saysLabel, this.saysMeta,
      h("fieldset", { class: "group" }, h("legend", {}, "Details"), this.why));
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
    enable(this.stopBtn, "stop");
    enable(this.calBtn, "cal");
    enable(this.getBtn, "get");
    for (const sel of [this.gain, this.testPower]) {
      sel.disabled = !b.set.enabled;
      sel.title = b.set.reason;
    }
    this.ledPower.disabled = !b.led.enabled;
    if (st) {
      this.showValue(this.gain, String(st.gain));
      this.showValue(this.testPower, String(st.pct));
    }

    const prog = calProgress(sen);
    this.progress.hidden = this.progressText.hidden = prog === null;
    if (prog !== null) {
      (this.progress.firstElementChild as HTMLElement).style.width = `${prog}%`;
      setText(this.progressText, `${prog} %`);
    }

    // Tiles
    const stale = !live && age !== null ? formatAge(age) : "";
    this.sensorTile.set(st ? (st.found ? "OK" : "FAULT") : "--", st?.busy ? (st.calibrating ? "calibrating" : "testing") : "");
    this.sensorTile.value.className = `value ${st ? (st.found ? "c-green" : "c-orange") : ""}`;
    this.ledTile.set(st ? st.led.toUpperCase() : "--", st && st.led !== "off" ? `${st.led_pct} %` : "");
    this.ledTile.value.className = `value led-${st?.led ?? "off"}`;
    this.gainTile.set(st ? gainName(st.gain) : "--", st ? `full scale ${st.fs}` : "");
    this.calTile.set(st ? (st.cal_ok ? "VALID" : st.cal_stored ? "NO POINT" : "NONE") : "--", st ? (st.cal_stored && !st.cal_ok ? "not for these settings" : "") : "");
    this.calTile.value.className = `value ${st ? (st.cal_ok ? "c-green" : "c-orange") : ""}`;
    for (const t of [this.sensorTile, this.ledTile, this.gainTile, this.calTile]) t.stale(!live && !!st, stale);

    // Chart
    const r = sen.reading;
    this.chart.update(r, !live);
    setText(this.chartTitle, r ? `AS7341 · ${r.src.toUpperCase()}` : "AS7341");
    setText(this.chartMeta, r ? `${gainName(r.gain)} · ${r.led}${r.led !== "off" ? ` ${r.led_pct} %` : ""}${r.phase ? ` · ${r.phase}` : ""} · ${fmtClock(r.ms)}` : "");

    this.renderRuns();
    this.renderSays();
    this.renderSamples();

    // Calibration
    const cal = sen.cal;
    setText(this.calState, st ? (st.calibrating ? "CALIBRATING…" : st.cal_ok ? "VALID for these settings" : st.cal_stored ? "STORED · no point for these settings" : "NOT CALIBRATED") : "--");
    this.calState.className = `cal-state ${st?.cal_ok ? "ok-text" : "warn-text"}`;
    setText(this.calLabel, calText(cal));
    this.grid.update(cal, sen.calPoints, st);
  }

  /** A select shows the boat's value unless the user is choosing. */
  private showValue(sel: HTMLSelectElement, value: string): void {
    if (document.activeElement === sel) return;
    if (![...sel.options].some((o) => o.value === value)) sel.append(h("option", { value }, sel === this.gain ? gainName(Number(value)) : `${value} %`));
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
      this.runsBody.replaceChildren(h("tr", {}, h("td", { colspan: 7, class: "note" }, "No test yet")));
      return;
    }
    this.runsBody.replaceChildren(...runs.map((r) => h("tr", {},
      h("td", { class: "mono" }, `${r.run} / ${r.runs}`), h("td", { class: "mono" }, r.pass),
      h("td", { class: "mono" }, gainName(r.gain)), h("td", { class: "mono" }, `${r.pb} / ${r.pa} %`),
      h("td", {}, r.sat ? "yes" : "no"),
      h("td", { class: "mono" }, signalText(r.cyano, r.cyano_min)),
      h("td", {}, r.says ? saysBadge(r.says) : h("span", { class: "note" }, "…"), r.reason ? h("span", { class: "note" }, " " + r.reason.replace(/_/g, " ")) : null))));
  }

  private renderSays(): void {
    const d = this.state.sensor.samples[0];
    const key = d ? `${d.n}|${d.ms}` : "";
    if (key === this.detectKey) return;
    this.detectKey = key;
    if (!d) {
      this.saysBig.replaceChildren(h("span", { class: "note" }, "no data"));
      setText(this.saysLabel, "");
      setText(this.saysMeta, "");
      this.why.replaceChildren();
      return;
    }
    this.saysBig.replaceChildren(saysBadge(d.says));
    setText(this.saysLabel, d.text);
    setText(this.saysMeta, `sample #${d.n} · ${fmtClock(d.ms)}` + (d.lat !== null && d.lon !== null ? ` · ${d.lat.toFixed(5)}, ${d.lon.toFixed(5)}` : " · no position"));
    // Shown as text, in the boat's words (PROTOCOL.md section 9).
    this.why.replaceChildren(...sampleDetails(d).map(([k, v]) => h("div", { class: "kv" }, h("span", { class: "k" }, k), h("span", { class: "mono" }, v))));
  }

  private renderSamples(): void {
    const samples = this.state.sensor.samples;
    const key = samples.map((s) => `${s.n}|${s.ms}`).join();
    if (key === this.samplesKey) return;
    this.samplesKey = key;
    if (!samples.length) {
      this.samplesBody.replaceChildren(h("tr", {}, h("td", { colspan: 5, class: "note" }, "No samples yet")));
      return;
    }
    this.samplesBody.replaceChildren(...samples.map((s) => h("tr", {},
      h("td", { class: "mono" }, `#${s.n}`), h("td", { class: "mono" }, fmtClock(s.ms)),
      h("td", { class: "mono" }, s.lat !== null && s.lon !== null ? `${s.lat.toFixed(6)}, ${s.lon.toFixed(6)}` : "–"),
      h("td", {}, saysBadge(s.says)),
      h("td", { class: "mono" }, signalText(s.cyano, s.cyano_min)))));
  }

  private async send(t: SensorCommand, what: string, args?: Record<string, string | number>): Promise<void> {
    this.showResult("");
    const r = await this.connection.command(t, args);
    if (!r.ok) this.showResult(`${upper(failWord(r))} · ${what} · ${whyText(r.why)} · ${fmtClock(Date.now())}`);
    this.render(Date.now()); // a refused setting goes back to the boat's value
  }

  private showResult(text: string): void {
    this.result.hidden = !text;
    setText(this.result, text);
  }
}
