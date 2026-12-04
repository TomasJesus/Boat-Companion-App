# Protocol: boat companion app ↔ boat firmware

> **Status: NOT DECIDED. No protocol version yet.** Nothing here is agreed. Everything below
> is either a rule from `CLAUDE.md` or marked **proposal**. Do not build on a proposal until it
> is agreed.
> Rules for changes, once agreed:
> 1. Edit this file first, then update the boat firmware and the app.
> 2. Bump `proto` on every breaking change.

## 1. Transport (proposal)

Bluetooth LE only. One "UART-style" service: a write characteristic (app → boat) and a notify
characteristic (boat → app), carrying newline-terminated JSON messages with a type field `t`.
UUIDs, MTU and framing details: not proposed yet.

## 2. General rules (from CLAUDE.md)

- Every command gets an answer: accepted, or refused with a reason.
- Safety commands are idempotent and carry an id, so a re-sent E-stop is harmless.
- Messages are compact (BLE packets are ~20–240 bytes).
- Long data (route, run data, log file) goes in numbered chunks with a total count and a
  checksum; the receiver confirms. A route is never half sent; a run download is complete only
  when every chunk and the checksum match.
- Telemetry ~1–2 messages/s while connected. Raw sensor channels only when there is a new reading.
- Units: WGS84 decimal degrees (`lat`, `lon`), metres, seconds, percent; UTC (ms in messages).
- Sensor messages start from the bacteria sensor bench protocol (protocol 6: `reading`,
  `test`, `detect`, `cal`, `calpt`, `state`).

## 3. Boat → app

Not proposed yet.

## 4. App → boat

Not proposed yet.

## 5. Chunked transfers

Not proposed yet.

## 6. Open points

See `docs/PLAN.md` section 4.
