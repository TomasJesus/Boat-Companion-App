// Runs page decisions and texts, pure so they can be tested.

import type { DownloadInfo } from "../../api/envelopes";
import { EV_DISARMED, EV_ESTOP, EV_STOPPED, EV_FENCE, EV_MISSION_DONE, type BoatRunInfo } from "../../api/protocol";
import type { RunMeta } from "../../api/runs";

/** What the app can do with one run on the boat's list. */
export type BoatRunStatus =
  | { kind: "recording" } // still being recorded: the boat refuses it
  | { kind: "downloading"; got: number; total: number | null }
  | { kind: "saved" } // a complete copy with the same checksum is stored
  | { kind: "resume"; got: number; total: number | null } // an incomplete copy is stored
  | { kind: "new" };

export function boatRunStatus(run: BoatRunInfo, local: RunMeta[], dl: DownloadInfo | null): BoatRunStatus {
  if (!run.done) return { kind: "recording" };
  if (dl && dl.run === run.id && dl.state === "sending") return { kind: "downloading", got: dl.got, total: dl.total };
  const mine = local.find((m) => m.id === run.id);
  if (mine?.complete && mine.crc === run.crc) return { kind: "saved" };
  if (mine && !mine.complete && mine.source === "boat" && mine.chunks) return { kind: "resume", got: mine.chunks[0], total: mine.chunks[1] };
  return { kind: "new" };
}

/** "5 Dec 14:02" in the PC's local time. */
export function runTitle(ms: number | null | undefined): string {
  if (typeof ms !== "number") return "unknown time";
  const d = new Date(ms);
  return `${d.getDate()} ${d.toLocaleString("en-GB", { month: "short" })} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function fmtMinutes(s: number | null | undefined): string {
  if (typeof s !== "number") return "?";
  return s < 60 ? `${s} s` : `${Math.round(s / 60)} min`;
}

export function fmtBytes(n: number): string {
  return n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} kB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** The second line of a run in the list. */
export function runLine(m: RunMeta): string {
  if (!m.complete && m.source === "boat" && m.chunks) return `${m.chunks[0]} / ${m.chunks[1] ?? "?"} chunks`;
  const parts = [fmtMinutes(m.duration_s), `${m.samples} sample${m.samples === 1 ? "" : "s"}`];
  if (m.source === "sd") parts.push("SD");
  return parts.join(" · ");
}

const END_TEXT: Record<string, string> = {
  [EV_MISSION_DONE]: "Mission complete",
  [EV_ESTOP]: "Stopped by E-stop",
  [EV_FENCE]: "Stopped: left the geofence",
  [EV_DISARMED]: "Disarmed",
  [EV_STOPPED]: "Stopped by the boat",
};

/** How the run ended, from the boat's close record. */
export function endText(why: string | null | undefined): string {
  if (!why) return "no end recorded";
  return END_TEXT[why] ?? why;
}

/** Why a stored run is not complete, in a few words (null when it is). */
export function incompleteReason(m: RunMeta): string | null {
  if (m.complete) return null;
  if (m.source === "sd") return m.closed ? "file damaged" : "the file ends without its close record";
  return "not every chunk arrived: resume the download";
}
