// The Runs page: get a run off the boat (download, or the SD card file), check that it is
// complete, review it on the map, export it. Everything shown is the boat's own record.

import { api, failWord, type Connection } from "../../api/connection";
import { CMD_RUNS, whyText, type BoatRunInfo } from "../../api/protocol";
import type { ExportKind, RunMeta, RunReview } from "../../api/runs";
import { downloadButton, runsListButton } from "../../state/rules";
import type { AppState, Store } from "../../state/store";
import { h, setClass, setEnabled, setText } from "../../ui/dom";
import { fmtClock, fmtDuration } from "../../ui/format";
import { help } from "../../ui/help";
import { sidePanes } from "../../ui/panes";
import { saysBadge } from "../../ui/says";
import { Tile } from "../../ui/tile";
import type { Page } from "../page";
import { boatRunStatus, endText, fmtBytes, fmtMinutes, incompleteReason, runLine, runTitle } from "./model";
import { RunMap } from "./runmap";

const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

const MAX_IMPORT_BYTES = 50_000_000; // as the backend (runs_store.MAX_IMPORT_BYTES)
const EXPORTS: { kind: ExportKind; label: string }[] = [
  { kind: "geojson", label: "GeoJSON" },
  { kind: "gpx", label: "GPX" },
  { kind: "telemetry", label: "Telemetry CSV" },
  { kind: "samples", label: "Samples CSV" },
];

function panel(title: string | Node, tip: string | null, ...body: (Node | null)[]): { el: HTMLElement; right: HTMLElement; title: HTMLElement } {
  const right = h("div", { class: "right" });
  const t = h("h2", {}, title, tip ? help(tip) : null);
  const el = h("section", { class: "panel" }, h("div", { class: "caption" }, t, right), h("div", { class: "body" }, ...body));
  return { el, right, title: t };
}

function kv(label: string, value: Node | string): HTMLElement {
  return h("div", { class: "kv" }, h("span", { class: "k" }, label), typeof value === "string" ? h("span", {}, value) : value);
}

/** When the run started: from the file, else the boat's list, else when it was stored. */
function startOf(m: RunMeta): number {
  return m.start_ms ?? m.boat?.ms ?? m.saved_ms;
}

function stateChip(complete: boolean): HTMLElement {
  return h("span", { class: `state-chip ${complete ? "ok" : "warn"}` }, complete ? "COMPLETE" : "INCOMPLETE");
}

export class RunsPage implements Page {
  readonly el: HTMLElement;
  private state: AppState;
  private visible = false;

  private runs: RunMeta[] = [];
  private selected: string | null = null;
  private review: RunReview | null = null;
  private loadToken = 0;

  private list = h("div", { class: "run-list" });
  private listCount = h("span");
  private fileInput: HTMLInputElement;
  private importBtn: HTMLButtonElement;
  private result = h("div", { class: "msg-line" });

  private checkBtn: HTMLButtonElement;
  private boatBody = h("tbody");
  private boatKey = "";
  private boatNote = h("div", { class: "note" });
  private progress = h("div", { class: "progress" }, h("div", { class: "fill" }));
  private progressText = h("div", { class: "note mono" });
  private boatResult = h("div", { class: "refusal", hidden: true });
  private downloading = false;

  private map: RunMap;
  private detail = h("div", { class: "col" });
  private samplesBody = h("tbody");

  constructor(store: Store, private connection: Connection) {
    this.state = store.state;

    this.fileInput = h("input", { type: "file", accept: ".jsonl,.json,.txt,.log", hidden: true, onchange: () => void this.importFile() });
    this.importBtn = h("button", { class: "btn", type: "button", onclick: () => this.fileInput.click() }, "Import SD log…");
    const local = panel("Runs", "Runs stored on this PC (data folder, runs\\). Complete: every chunk arrived and the checksum matches, or the SD file ends with its close record.",
      this.list, h("div", { class: "row" }, this.importBtn, help("A run file copied from the boat's SD card. The card is the complete record of a run, also when the boat was out of range.")),
      this.fileInput, this.result);
    local.right.append(this.listCount);

    this.checkBtn = h("button", { class: "mini", type: "button", onclick: () => void this.askBoat(), title: "Ask the boat for its runs" }, "Check");
    const boat = panel("On the boat", "The newest runs on the boat's SD card. Download needs the boat in range; a broken download keeps what arrived and resumes from there.",
      this.boatNote,
      h("div", { class: "listview" }, h("table", {}, h("thead", {}, h("tr", {}, ...["Start", "Length", ""].map((t) => h("th", {}, t)))), this.boatBody)),
      this.progress, this.progressText, this.boatResult);
    boat.right.append(this.checkBtn);

    const mapBox = h("div", { class: "mapbox" });
    this.map = new RunMap(mapBox, (i) => this.selectSample(i, false));

    this.el = h("div", { class: "runs" });
    const bars = sidePanes(this.el, { key: "boatcompanion.panes.runs", left: 280, right: 300, middle: 360 });
    this.el.append(h("div", { class: "col" }, local.el, boat.el), bars.left!, mapBox, bars.right!, this.detail);

    this.renderDetail();
    store.subscribe((state) => {
      const before = this.state;
      this.state = state;
      if (!this.visible) return;
      this.renderBoat(Date.now());
      // A download (from any window) finished: its run is now stored.
      const dl = state.download;
      if (dl && dl !== before.download && dl.state !== "sending") void this.refresh(dl.run === this.selected ? dl.run : this.selected);
    });
  }

  show(): void {
    this.visible = true;
    void this.refresh(this.selected);
    if (runsListButton(this.state, Date.now()).enabled) void this.askBoat(); // opening the page asks once
    this.renderBoat(Date.now());
  }

  hide(): void {
    this.visible = false;
  }

  tick(now: number): void {
    this.renderBoat(now);
  }

  // ---------------------------------------------------------------- stored runs

  /** Reload the list; keep (or pick) the selection and reload it. */
  private async refresh(select: string | null): Promise<void> {
    try {
      this.runs = await api.listRuns();
    } catch (e) {
      this.showResult(`Runs not loaded · ${(e as Error).message}`, false);
      return;
    }
    const keep = select && this.runs.some((r) => r.id === select) ? select : this.runs[0]?.id ?? null;
    this.renderList();
    this.boatKey = ""; // "saved" marks depend on the list
    this.renderBoat(Date.now());
    await this.select(keep, true);
  }

  private renderList(): void {
    setText(this.listCount, String(this.runs.length));
    if (!this.runs.length) {
      this.list.replaceChildren(h("div", { class: "note pad" }, "No runs yet: download one from the boat or import an SD log."));
      return;
    }
    this.list.replaceChildren(...this.runs.map((m) => h("button", {
      type: "button", class: `run-item${m.id === this.selected ? " sel" : ""}`, title: m.id,
      onclick: () => void this.select(m.id, false),
    }, h("div", { class: "top" }, h("span", {}, runTitle(startOf(m))), stateChip(m.complete)), h("div", { class: "sub" }, runLine(m)))));
  }

  private async select(id: string | null, reload: boolean): Promise<void> {
    if (id === this.selected && !reload) return;
    this.selected = id;
    this.renderList();
    const token = ++this.loadToken;
    if (!id) {
      this.review = null;
    } else {
      try {
        const review = await api.getRun(id);
        if (token !== this.loadToken) return; // another run was picked meanwhile
        this.review = review;
      } catch (e) {
        if (token !== this.loadToken) return;
        this.review = null;
        this.showResult(`Run ${id} not loaded · ${(e as Error).message}`, false);
      }
    }
    this.map.show(this.review);
    this.renderDetail();
  }

  private async importFile(): Promise<void> {
    const file = this.fileInput.files?.[0];
    this.fileInput.value = ""; // the same file can be picked again
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) {
      this.showResult(`Not imported · ${file.name} is too large for a run file`, false);
      return;
    }
    this.importBtn.disabled = true;
    try {
      const meta = await api.importRun(file.name, await file.text());
      const how = meta.complete ? "complete" : `INCOMPLETE: ${incompleteReason(meta)}`;
      this.showResult(meta.already ? `${file.name}: already stored as ${meta.id}` : `Imported ${file.name} · ${how}`, meta.complete);
      await this.refresh(meta.id);
    } catch (e) {
      this.showResult(`Not imported · ${file.name} · ${(e as Error).message}`, false);
    } finally {
      this.importBtn.disabled = false;
    }
  }

  private showResult(text: string, good: boolean): void {
    setText(this.result, text ? `${text} · ${fmtClock(Date.now())}` : "");
    this.result.className = `msg-line ${good ? "good" : "bad"}`;
  }

  // ---------------------------------------------------------------- on the boat

  private async askBoat(): Promise<void> {
    this.showBoatResult("");
    const r = await this.connection.command(CMD_RUNS);
    if (!r.ok) this.showBoatResult(`${upper(failWord(r))} · list runs · ${whyText(r.why)}`);
  }

  private async download(run: BoatRunInfo): Promise<void> {
    this.showBoatResult("");
    this.downloading = true;
    this.renderBoat(Date.now());
    try {
      const r = await api.downloadRun(run.id);
      const name = runTitle(run.ms);
      if (r.state === "complete") this.showResult(`Downloaded ${name} · complete, checksum ✓`, true);
      else if (r.state === "incomplete") this.showBoatResult(`${name} incomplete · ${r.why ?? ""} · Resume to get the rest`);
      else this.showBoatResult(`${r.state === "refused" ? "Refused" : "Not sent"} · download ${name} · ${whyText(r.why)}`);
      await this.refresh(r.state === "refused" || r.state === "failed" ? this.selected : run.id);
    } catch (e) {
      this.showBoatResult(`Not sent · download · ${(e as Error).message}`);
    } finally {
      this.downloading = false;
      this.boatKey = "";
      this.renderBoat(Date.now());
    }
  }

  private showBoatResult(text: string): void {
    this.boatResult.hidden = !text;
    setText(this.boatResult, text ? `${text} · ${fmtClock(Date.now())}` : "");
  }

  private renderBoat(now: number): void {
    const state = this.state;
    const listBtn = runsListButton(state, now);
    setEnabled(this.checkBtn as HTMLButtonElement, listBtn.enabled, listBtn.reason);
    const dlBtn = this.downloading ? { enabled: false, reason: "a download is running" } : downloadButton(state, now);

    const boatRuns = state.boatRuns;
    setText(this.boatNote, !listBtn.enabled && !boatRuns ? `Not available: ${listBtn.reason}` : !listBtn.enabled ? `Last list · ${listBtn.reason}` : "");
    this.boatNote.hidden = !this.boatNote.textContent;

    // Progress of a running download
    const dl = state.download;
    const sending = dl?.state === "sending";
    this.progress.hidden = this.progressText.hidden = !sending;
    if (sending && dl) {
      const pct = dl.total ? Math.round((100 * dl.got) / dl.total) : 0;
      (this.progress.firstElementChild as HTMLElement).style.width = `${pct}%`;
      setText(this.progressText, `${dl.run} · ${dl.got} / ${dl.total ?? "?"} chunks`);
    }

    const sim = state.linkKind === "sim";
    const key = JSON.stringify([boatRuns, dlBtn, sending ? [dl?.run, dl?.got] : null, sim, this.runs.map((r) => [r.id, r.complete, r.crc, r.chunks])]);
    if (key === this.boatKey) return;
    this.boatKey = key;
    if (!boatRuns) {
      this.boatBody.replaceChildren(h("tr", {}, h("td", { colspan: 3, class: "note" }, "Not asked yet")));
      return;
    }
    if (!boatRuns.length) {
      this.boatBody.replaceChildren(h("tr", {}, h("td", { colspan: 3, class: "note" }, "No runs on the boat")));
      return;
    }
    this.boatBody.replaceChildren(...boatRuns.map((run) => {
      const st = boatRunStatus(run, this.runs, dl);
      const btn = (label: string) => {
        const b = h("button", { class: "btn small", type: "button", onclick: () => void this.download(run) }, label);
        setEnabled(b, dlBtn.enabled, dlBtn.reason);
        return b;
      };
      const action =
        st.kind === "recording" ? h("span", { class: "note" }, "recording…")
        : st.kind === "downloading" ? h("span", { class: "note mono" }, `${st.total ? Math.round((100 * st.got) / st.total) : 0} %`)
        : st.kind === "saved" ? h("button", { class: "link-btn ok-text", type: "button", title: "Show this run", onclick: () => void this.select(run.id, false) }, "✓ saved")
        : st.kind === "resume" ? btn(`Resume ${st.got}/${st.total ?? "?"}`)
        : btn("Download");
      const sd = sim && run.done
        ? h("a", { class: "link-btn", href: api.simSdUrl(run.id), download: `${run.id}.jsonl`, title: "Simulator only: save the simulated SD card file, to try Import SD log" }, "SD")
        : null;
      const length = run.end_ms ? fmtMinutes(Math.round((run.end_ms - run.ms) / 1000)) : "–";
      return h("tr", { title: `${run.id} · ${run.lines} lines` },
        h("td", { class: "mono" }, runTitle(run.ms)),
        h("td", { class: "mono" }, `${length} · ${fmtBytes(run.len)}`),
        h("td", { class: "act" }, action, sd ? " " : null, sd));
    }));
  }

  // ---------------------------------------------------------------- the selected run

  private renderDetail(): void {
    const r = this.review;
    if (!r) {
      this.detail.replaceChildren(panel("Run", null, h("div", { class: "note" }, this.runs.length ? "Pick a run on the left." : "No run selected.")).el);
      return;
    }
    const m = r.meta;
    const st = r.stats;

    // Completeness: what the app checked, never the sensor data
    const reason = incompleteReason(m);
    const checks = h("fieldset", { class: `group${m.complete ? "" : " attention"}` },
      h("legend", {}, "Completeness", help(m.source === "boat"
        ? "A download is complete when every chunk arrived and the file's length and checksum match what the boat sent. An incomplete run shows what arrived without a gap."
        : "An SD file is complete when it ends with its close record and the line count in it matches.")),
      reason ? h("div", { class: "warn-text" }, reason) : null,
      kv("Source", m.source === "boat" ? "boat (download)" : `SD card · ${m.file ?? ""}`),
      m.source === "boat" && m.chunks ? kv("Chunks", `${m.chunks[0]} / ${m.chunks[1] ?? "?"}`) : null,
      kv("Checksum", h("span", { class: m.crc_ok ? "ok-text" : "" }, m.crc ? `${m.crc}${m.crc_ok ? " ✓" : ""}` : "–")),
      kv("Lines", h("span", { class: r.closed ? "ok-text" : "warn-text" }, `${r.lines}${r.closed ? " · closed ✓" : " · no close record"}`)),
      r.bad_lines ? kv("Damaged lines", h("span", { class: "warn-text" }, `${r.bad_lines} skipped`)) : null,
      kv("Time", st.start_ms ? `${fmtClock(st.start_ms)} – ${st.end_ms ? fmtClock(st.end_ms) : "?"}` : "–"));

    const samples = new Tile("SAMPLES");
    samples.set(String(st.samples));
    const dist = new Tile("DISTANCE", "m");
    if (st.distance_m < 1000) dist.set(String(st.distance_m), "", "m");
    else dist.set((st.distance_m / 1000).toFixed(2), "", "km");
    const dur = new Tile("DURATION");
    dur.set(st.duration_s !== null ? fmtDuration(st.duration_s * 1000) : "--");
    const bat = new Tile("BATTERY", "%", "c-cyan");
    bat.set(st.battery ? `${st.battery[0]}→${st.battery[1]}` : "--");

    const stats = h("div", { class: "tiles2" }, samples.el, dist.el, dur.el, bat.el);
    const ended = kv("Ended", endText(st.end_why));

    this.samplesBody.replaceChildren(...(r.samples.length ? r.samples.map((smp, i) => h("tr", { onclick: () => this.selectSample(i, true) },
      h("td", { class: "mono" }, `#${smp.n ?? "?"}`),
      h("td", { class: "mono" }, smp.ms !== null ? fmtClock(smp.ms) : "?"),
      h("td", {}, saysBadge(smp.says)),
      h("td", {}, smp.text ?? ""))) : [h("tr", {}, h("td", { colspan: 4, class: "note" }, "No samples in this run"))]));
    const sampleList = h("fieldset", { class: "group" }, h("legend", {}, "Samples", help("The boat's final answers in this run. Click one to find it on the map.")),
      h("div", { class: "listview", style: "max-height: 200px" }, h("table", {},
        h("thead", {}, h("tr", {}, ...["#", "Time", "Boat says", "Text"].map((t) => h("th", {}, t)))), this.samplesBody)));

    const events = h("fieldset", { class: "group" }, h("legend", {}, "Events"),
      h("div", { class: "listview", style: "max-height: 120px" }, h("table", {}, h("tbody", {},
        ...(r.events.length ? r.events.map((e) => h("tr", {}, h("td", { class: "mono" }, e.ms !== null ? fmtClock(e.ms) : "?"), h("td", {}, e.what ?? "", e.text ? ` · ${e.text}` : "")))
          : [h("tr", {}, h("td", { class: "note" }, "none"))])))));

    const exp = h("fieldset", { class: "group" }, h("legend", {}, "Export", help("Route, track and samples as GeoJSON / GPX; telemetry and samples as CSV, the boat's values unchanged. Each file is also saved in the run's folder.")),
      h("div", { class: "grid2" }, ...EXPORTS.map((x) => h("a", { class: "btn", href: api.exportUrl(m.id, x.kind), download: "" }, x.label))),
      this.state.demo ? null // a server has no folder to show
        : h("button", { class: "btn", type: "button", onclick: () => void api.openRunFolder(m.id).catch((e: Error) => this.showResult(`Folder not opened · ${e.message}`, false)) }, "Open folder"));

    const main = panel(`Run · ${runTitle(startOf(m))}`, null, checks, stats, ended);
    main.right.append(stateChip(m.complete));
    main.title.title = m.id;
    this.detail.replaceChildren(main.el, panel("Review", null, sampleList, events).el, panel("Files", null, exp).el);
  }

  private selectSample(i: number, pan: boolean): void {
    this.map.select(i, pan);
    [...this.samplesBody.children].forEach((row, k) => setClass(row, "sel", k === i));
    if (!pan) this.samplesBody.children[i]?.scrollIntoView({ block: "nearest" });
  }
}
