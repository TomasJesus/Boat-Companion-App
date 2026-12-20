import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Store } from "../state/store";
import { Connection } from "./connection";

/** Stands in for the browser's WebSocket: records what is sent. */
class FakeSocket {
  static OPEN = 1;
  static last: FakeSocket;
  readyState = 0;
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.last = this;
  }
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  close() {
    this.onclose?.();
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(env: unknown) {
    this.onmessage?.({ data: JSON.stringify(env) });
  }
}

describe("connection", () => {
  let store: Store;
  let conn: Connection;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeSocket);
    store = new Store();
    conn = new Connection(store, "ws://test/ws");
    conn.start();
  });

  afterEach(() => {
    conn.stop();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("follows the socket state and feeds envelopes to the store", () => {
    expect(store.state.socket).toBe("connecting");
    FakeSocket.last.open();
    expect(store.state.socket).toBe("open");
    FakeSocket.last.receive({ kind: "link", pc_ms: 1, connected: true, text: "sim" });
    expect(store.state.linkConnected).toBe(true);
  });

  it("ignores unreadable messages", () => {
    FakeSocket.last.open();
    FakeSocket.last.onmessage?.({ data: "not json" });
    expect(store.state.messages).toHaveLength(0);
  });

  it("matches the boat's answer to the command by id", async () => {
    const socket = FakeSocket.last;
    socket.open();
    const answer = conn.command("arm");
    const sent = socket.sent[0] as { kind: string; t: string; ref: string };
    expect(sent).toMatchObject({ kind: "cmd", t: "arm" });
    socket.receive({ kind: "cmd_sent", ref: sent.ref, id: 42, t: "arm" });
    socket.receive({ kind: "rx", pc_ms: 1, line: "", msg: { t: "ack", id: 41, ok: true } }); // someone else's
    socket.receive({ kind: "rx", pc_ms: 2, line: "", msg: { t: "ack", id: 42, ok: false, why: "no_route" } });
    await expect(answer).resolves.toEqual({ ok: false, why: "no_route" });
  });

  it("reports a command the backend could not send", async () => {
    const socket = FakeSocket.last;
    socket.open();
    const answer = conn.command("start");
    const ref = (socket.sent[0] as { ref: string }).ref;
    socket.receive({ kind: "cmd_failed", ref, t: "start", why: "boat not connected" });
    await expect(answer).resolves.toEqual({ ok: false, why: "boat not connected", notSent: true });
  });

  it("keeps a boat answer that arrives before the backend says it sent the command", async () => {
    // Over BLE the ack can beat "cmd_sent" (the write waits for the boat's confirmation).
    const socket = FakeSocket.last;
    socket.open();
    const answer = conn.command("s_led", { led: "amber" });
    const ref = (socket.sent[0] as { ref: string }).ref;
    socket.receive({ kind: "rx", pc_ms: 1, line: "", msg: { t: "ack", id: 7, cmd: "s_led", ok: true } });
    socket.receive({ kind: "cmd_sent", ref, id: 7, t: "s_led" });
    await expect(answer).resolves.toEqual({ ok: true, why: undefined });
  });

  it("gives up waiting after a timeout", async () => {
    FakeSocket.last.open();
    const answer = conn.command("disarm");
    vi.advanceTimersByTime(5000);
    await expect(answer).resolves.toMatchObject({ ok: false, why: "no answer from the boat", noAnswer: true });
  });

  it("does not send without a backend and reconnects by itself", async () => {
    await expect(conn.command("arm")).resolves.toMatchObject({ ok: false, notSent: true });
    expect(conn.estop()).toBe(false);
    const first = FakeSocket.last;
    first.close();
    expect(store.state.socket).toBe("closed");
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.last).not.toBe(first);
  });

  it("sends E-STOP without waiting (the backend re-sends it)", () => {
    FakeSocket.last.open();
    expect(conn.estop()).toBe(true);
    expect(FakeSocket.last.sent).toEqual([{ kind: "cmd", t: "estop" }]);
  });
});
