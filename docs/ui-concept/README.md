# UI concept (before M3)

Static mock-ups of the app's screens, made before building the frontend (docs/PLAN.md, M3).
Nothing here is the app: values are invented examples, the maps are drawings, not
OpenStreetMap tiles. Open any `.html` file in a browser to click between the screens; the
pictures below are screenshots of those files at 1440 px wide.

Style: dark by default, laid out like ground-control software for autonomous vehicles (big
map, instrument panel with large coloured numbers, page buttons in the toolbar, E-STOP always
on the right), with a classic-Windows touch: square corners, bevelled buttons and panels,
caption bars, group boxes, list views, a status bar, Tahoma text. Display font Chakra Petch,
numbers in Share Tech Mono. The map stays light (it is OpenStreetMap).

Text: the screens show labels and values only. Explanations sit behind small **?** buttons
(hover or click for a short tooltip); the Mission Live screen shows one opened as an example.

Colours: yellow = ARMED and the Arm button; purple `#9C00FF` = the third colour (selection,
active page, caption bars, the boat's track, bearing mark); red dashed = geofence; readouts:
speed green, heading yellow, distance orange, battery cyan. Stale values turn grey with their
age in orange.

## Mission flow

The Mission page has two views. It shows **Plan** while the boat is disarmed and switches to
**Live** by itself when the boat reports ARMED (which needs the route on the boat). A small
"⇄ Live view / ⇄ Plan view" button in the panel's caption switches by hand; it is out of the
way on purpose.

- **Arm:** one click, no dialog (only possible with this route on the boat).
- **Start:** only after arming; asks once with a summary. This is the only pop-up.
- **Disarm:** one click, stops the boat at once.
- **E-STOP:** top bar, one click, re-sent until the boat confirms.

### 1 · Plan: editing (checks fail)

![Mission plan, editing](img/mission.png)

### 2 · Plan: route uploaded, ARM is one click

![Mission plan, ready to arm](img/plan-ready.png)

### 3 · Armed: the view switched to Live, Start asks once

![Start confirmation](img/start.png)

### 4 · Live: on a mission, DISARM stops at once

![Mission live](img/live.png)

## Telemetry: boat out of range

Every value keeps the last thing the boat sent, greyed with its age. The banner says the boat
keeps going and that E-STOP cannot reach it. The session log shows every message unchanged.

![Telemetry page](img/telemetry.png)

## Sensor: calibration and diagnosis

Commands and the boat's refusals, the 10 AS7341 channels (raw counts as a share of full
scale), the boat's answer with per-run details, recent readings and the calibration grid.

![Sensor page](img/sensor.png)

## Runs: review a run

Completeness check against the boat's line count and checksum, the track and the samples
coloured by the boat's answer. The interpolated layer is the stretch goal, labelled as
visualisation only.

![Runs page](img/runs.png)

## E-STOP states

![E-STOP states](img/estop.png)
