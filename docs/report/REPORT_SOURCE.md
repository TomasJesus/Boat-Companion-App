# Algae Bloom Sentinel: bacteria sensor and boat companion app. Complete technical record for the report

> **For the reader (an AI assistant helping to write the SPRO3 semester report).**
> This one file holds everything about the two software-heavy parts of the *Algae Bloom
> Sentinel* boat that one team member built: the **bacteria (cyanobacteria) sensor** and
> the **boat companion app** (desktop app, boat-side link library, online demo). It explains
> how all the code works and why it was built that way. It holds all the test data that was
> collected and the development history (versions, iterations, what went wrong, what changed).
>
> How it was made: compiled on 14 Dec 2026 from the two repositories (`Bacteria Sensor Test
> Rig` and `Boat companion app`), their git histories, the design documents (`PLAN.md`,
> `PROTOCOL.md`), the bench test logs of the sensor rig (`gui/logs/*.txt`) and the app's
> session logs from the hardware tests (`Documents\BoatCompanion\logs`). The SD card run file
> was also used. The data tables in Part D and Appendix A were generated from the raw logs by a
> script. Part B is the sensor rig's own development report, included unchanged apart from
> the heading levels.
>
> Markers used throughout:
> - **Measured**: comes from a log file, with numbers.
> - **Design / decision**: what was decided and why.
> - **Literature claim**: gathered by an AI assistant during development, **without
>   citations**. It must be checked against primary sources before it goes into the report.
> - **Simulated**: comes from the app's simulator. It is canned or random data, **never
>   evidence about the real boat or water**.
>
> The project values honesty about limits over overclaiming: it is a proof of concept, not a
> product or a calibrated instrument. Part B section 10 and Part E list the limits. Please
> carry them into the report.

## Contents

- **Part A. Overview:** the product, the pieces, how they fit, the combined timeline.
- **Part B. The bacteria sensor:** the full development and test record: physics, hardware,
  algorithm, eight iterations, methods, all results, limits. It is the sensor rig's
  `docs/DEVELOPMENT_REPORT.md`. Its own section numbers (1 to 14) refer to Part B.
- **Part C. The companion app: how the code works:** requirements, architecture, protocol
  v1, backend, simulator, frontend (with the sensor chart zoom), BoatLink firmware, desktop
  executable, online demo, data files, testing, development history.
- **Part D. Hardware tests of the app ↔ boat link (7–8 Dec 2026):** the measured results, the
  run-download failure and its fix, and the generated per-session data.
- **Part E. Limitations and future work (app side).**
- **Appendix A. Sensor bench data, session by session:** every session's timeline, labels and
  notes, calibration grids, per-label statistics, every final answer, mean spectra (generated
  from the raw logs).
- **Appendix B. Protocol v1:** the full app ↔ boat contract (`docs/PROTOCOL.md`).
- **Appendix C. Data files that come with this document.**

---

# Part A. Overview

## A1. The product and where these parts fit

*Algae Bloom Sentinel* is the boat of Semester Project 3 (Mechatronics, SDU Sønderborg, autumn
2026). It is an autonomous surface boat that samples a lake, detects **cyanobacteria
(blue-green algae)** and logs where they are. The team has six members. The boat's navigation
firmware (motors, GPS, compass, route following) is written by teammates. The part described
here is:

| Part | What it is | Where it runs |
|---|---|---|
| **BacteriaSensor** library | Fluorescence sensor: AS7341 spectral sensor + blue (470 nm) and amber (593 nm) LED banks. The measurement, calibration and **detection decision** run on the microcontroller | Boat microcontroller (ESP32-S3); developed on a D1 mini bench rig |
| Bench test console | PySide6 PC program used only to develop and test the sensor | PC, USB serial (bench only) |
| **BoatLink** library | The boat side of the app ↔ boat link: Bluetooth LE, the safety rules (arm / start / E-stop), route storage, SD card run log, sensor commands | Boat microcontroller, next to the navigation code |
| **Boat companion app** | Desktop app (Python backend + web UI): plan a route on a map, upload it, arm / start / E-stop, live telemetry, sensor calibration and diagnosis, download and review a run (with a bacteria map) | The user's laptop; talks to the boat over Bluetooth LE |
| Simulated boat | A boat in software inside the app's backend, same protocol and same safety behaviour | Inside the app (development, tests, demos) |
| Online demo | The same app on a free web host, simulated boat only, for the teacher | Render (Docker), set up by the user |

```
 Browser (Firefox / Zen, Chrome, Edge)                 the UI: plain web, no hardware APIs
        │  HTTP + one WebSocket, localhost only
        ▼
 Python backend (FastAPI)  — the companion app        the user's laptop
   ├─ boat_link: Bluetooth LE (bleak) ─────────────┐   ← the only code that talks to the boat
   ├─ sim: simulated boat, same interface          │   ← development, tests, demos, online demo
   └─ routes / runs / logs: files on disk          │
                                                   │  Bluetooth LE, Nordic UART Service,
                                                   │  JSON lines, protocol v1
                                                   ▼
 Boat microcontroller (ESP32-S3)
   ├─ boat code (teammates): GPS, motors, navigation, decides where to sample
   ├─ BoatLink: link, safety rules, route, SD card run log
   └─ BacteriaSensor: LEDs + AS7341, calibration, detection ("cyano / no cyano / uncertain")
```

## A2. The two repositories

| Repository | Contents | Git history |
|---|---|---|
| `Bacteria Sensor Test Rig` | Bench firmware (D1 mini, PlatformIO), the portable **BacteriaSensor** library, the PC bench console (PySide6), unit tests (91), bench logs (the sensor test data), docs (`PLAN.md`, `PROTOCOL.md` = bench serial protocol v6, `DEVELOPMENT_REPORT.md`) | 8 commits, 25 Nov – 3 Dec 2026 |
| `Boat companion app` | `backend/` (Python), `frontend/` (TypeScript), `firmware/` (BoatLink + a copy of BacteriaSensor + bench sketch for the ESP32-S3 dev board), `desktop/` (executable), `server/` (online demo), docs (`PLAN.md`, `PROTOCOL.md` = app ↔ boat protocol v1, UI concept) | 7 commits, 4–7 Dec 2026, plus later uncommitted work (7–14 Dec) |

The `firmware/lib/BacteriaSensor` folder in the app repository is an **identical copy** of
the rig's library (checked file by file). The sensor algorithm has not changed since firmware
0.7.0 (27 Nov 2026).

## A3. Combined timeline

| Date (2026) | Sensor | Companion app |
|---|---|---|
| before 25 Nov | Original one-file test sketch: LEDs, readings, dark–blue–dark–amber difference | – |
| 25 Nov | Repo, architecture (portable C + hardware layer + bench layer), PC console, first rules (fw 0.2.0 → 0.5.0), calibration grid, logging, test session 1 | – |
| 26 Nov | Ratio-based detection (fw 0.6.0); test sessions 2, 3, 4 | – |
| 27 Nov | **Final rule** (fw 0.7.0): cyanobacteria from `chl_amber` alone | – |
| 30 Nov | Test session 5 (hardware check of 0.7.0) | – |
| 2 Dec | BacteriaSensor library for the boat (one header, ESP32 support) | – |
| 3 Dec | Advanced library functions for the companion app; app plan | Decisions: local web app, Python backend, BLE in the backend, safety model |
| 4 Dec | – | Repo, UI concept v3, backend + simulator + frontend shell, Mission page (M0–M4) |
| 5 Dec | – | Map editing and routing; Telemetry and Sensor pages (M5, M6); Runs page and heat map v0 (M7, M12) |
| 6 Dec | – | **Protocol v1 agreed** (PROTOCOL.md) and implemented in app + simulator (M9); desktop executable (M8); heat map improved |
| 7 Dec | – | **BoatLink** library + ESP32-S3 bench sketch (M10), Bluetooth link in the backend (M11); **first hardware tests over BLE**; run-download bug found and fixed the same evening |
| 8 Dec | – | Short BLE sessions (board not found: switched off) |
| 14 Dec | Development report compiled | Sensor chart zoom, online demo (M13), stricter download checks, this document |

## A4. Principles shared by both parts

- **The microcontroller decides, the PC displays.** Detection ("cyanobacteria / none /
  uncertain") runs on the boat. Neither the bench console nor the companion app computes,
  filters or judges sensor data. They show what the boat says. Allowed in the app: scaling,
  units, colours, stale-data timers, placing the boat's answers at its GPS positions, and a
  heat map that is clearly labelled as a visualisation.
- **Portable C core + one hardware file.** Both libraries (BacteriaSensor, BoatLink) keep all
  logic in plain C with no Arduino calls. All board access sits in one `*_hw_arduino.cpp`
  file behind a small interface (`bs_hw.h`, `bl_hw.h`). The same code therefore runs in PC
  unit tests on a fake board and on the real board.
- **The protocol document comes first.** `PROTOCOL.md` is the contract, versioned with a
  `proto` field. It is changed in the document first, then on both sides.
- **Simulator first.** The bench console has a simulated device (`--fake`). The app has a
  simulated boat (`--sim`). Every feature was built and tested against the simulation before
  the hardware.
- **Logs are evidence.** Both write one session log per run, with every line to and from
  the device unchanged and a PC timestamp, flushed after every line. Sample labels and notes
  go in the same file.
- **Safety on the boat, not in the app.** The arm / start / E-stop rules, the geofence and
  the end of the mission are enforced by the boat (BoatLink). Out of Bluetooth range the app
  cannot reach the boat, so it must not be needed for safety.

---


---

# Part B. The bacteria sensor: complete development and test record

> This part is the sensor rig's own report (`Bacteria Sensor Test Rig/docs/DEVELOPMENT_REPORT.md`,
> compiled 14 Dec 2026), included unchanged except that its headings are one level lower. Its
> section numbers (1 to 14) refer to this part.
> **Superseded in it:**
> - Section 11.2 describes the companion app as *planned*. It has since been built
>   (Part C), including one server deployment (the online demo, simulator only, section C9).
> - The bench board for the boat link is an ESP32-S3-DevKitC (N16R8). The Arduino Nano ESP32
>   remains the final board.
> - "Companion-app protocol with the boat team" (section 12) is done: protocol v1, Appendix B.

## Bacteria (cyanobacteria) sensor: complete development and test record

> **For the reader (an AI assistant helping to write the semester report).**
> This file is the complete technical record of the bacteria sensor subsystem of the
> *Algae Bloom Sentinel* boat (Semester Project 3D, Mechatronics, SDU Sønderborg, autumn 2026).
> It covers the physics, the hardware, the software architecture, every development iteration
> (what went wrong, what evidence showed it, what was changed), how every test was carried out,
> and all collected test data, summarised into tables.
>
> How to use it:
> - Everything here is from the project repository, its git history, the bench test logs
>   (`gui/logs/*.txt`) and the development conversations, compiled on 14 Dec 2026.
> - **Measured** results (from the logs) are marked as such and given with numbers. **Interpretations**
>   and **literature claims** are marked as such. The literature claims were gathered by an AI
>   assistant through web searches during development; **they have no citations here and must be
>   checked against primary sources before they go into the report.**
> - All numbers in section 9 were recomputed from the raw logs for this document with one
>   script, so they are consistent with each other even where older firmware versions reported
>   different quantities.
> - The project values honesty about limits over overclaiming (it is a proof of concept, not a
>   calibrated instrument). Section 10 lists the limits and threats to validity; please carry
>   them into the report.

---

### Contents

1. Project context
2. Hardware of the sensor
3. Measurement principle (physics) and wavelengths
4. Final system architecture (software)
5. Development timeline at a glance
6. Development iterations in detail
7. The final algorithm, step by step (firmware 0.7.0, protocol 6)
8. How the testing was done (methods)
9. Test data and results
10. Discussion, limitations and threats to validity
11. Integration into the boat and the companion app
12. Open questions and future work
13. Glossary
14. Appendices (files, protocol examples, log format, constants)

---

### 1. Project context

- **Course:** Semester Project 3D, Mechatronics Engineering (BEng), University of Southern
  Denmark, Sønderborg. Applied / product-development track: the report must tell the story
  **user need → concept → build → validation**. Team of six, budget 2000 DKK, parts only from
  Farnell / RS Denmark, a custom PCB is required, deadline before Christmas 2026.
- **The product:** *Algae Bloom Sentinel*, an autonomous surface boat that detects
  **cyanobacteria (blue-green algae) blooms** and logs where they are. Subsystems: Arduino
  Nano ESP32 controller, 2 × 24 V DC motors with an L298N driver, 12.8 V LFP battery with a
  boost converter, GPS (Adafruit Ultimate GPS v3), the **bacteria sensor** (this document), a
  planned turbidity sensor.
- **This subsystem:** a fluorescence sensor in a light-sealed sample chamber: an AS7341
  11-channel spectral sensor plus a blue and an amber LED bank. All analysis and the detection
  decision run on the microcontroller. A PC program (the "bench test console") was built only
  to develop and test it; it is not part of the boat.
- **Goal of the subsystem, as finally defined by the team (26 Nov 2026):** *consistently detect
  cyanobacteria*. Telling other algae apart from clean water is not required; a rare false
  "cyanobacteria" in a very dense green-algae spot is acceptable because the boat samples a
  wide area and a person reviews the data afterwards.
- **Test materials available:** dried commercial **spirulina** powder (a cyanobacterium,
  *Arthrospira*), dried **chlorella** (a green alga, the negative control), tap water, milk (for
  a turbid, non-fluorescent sample), an aluminium sheet (a strongly reflecting non-fluorescent
  target). Real blooms could not be tested (winter); all validation is indoors on a bench.

### 2. Hardware of the sensor

| Part | Details |
|---|---|
| Bench microcontroller | Wemos D1 mini clone (ESP8266, ESP-12F, CH340 USB), PlatformIO board `d1_mini`. Final boat: Arduino Nano ESP32 (ESP32-S3). |
| Spectral sensor | ams AS7341 breakout (Adafruit library), I2C (bench: SDA = D2, SCL = D1), 3.3 V. Channels F1–F8 (415, 445, 480, 515, 555, 590, 630, 680 nm), Clear, NIR (~910 nm). |
| Integration | ATIME = 29, ASTEP = 599 → (29+1)·(599+1) = **18000 counts full scale**, ~50 ms per integration. One full reading needs two integrations (the AS7341 reads its channels in two halves, "SMUX"), ~100–110 ms. |
| Gain | 11 steps: 0.5x, 1x, 2x, 4x, 8x, 16x, 32x, 64x, 128x, 256x, 512x (index 0–10). |
| Blue LED bank | 5 × 470 nm LEDs inside the chamber (+ one indicator LED outside), PWM on pin D5. |
| Amber LED bank | 5 × 593 nm LEDs inside the chamber (+ one indicator outside), PWM on pin D6. |
| LED drivers | Per bank: BD139 (NPN) driving a BC638 (PNP), high-side. **Pin HIGH = LEDs on.** PWM 1 kHz, 10-bit. The library has a one-line setting to invert this for a different driver. |
| Chamber | Light-sealed box; on the boat water flows in and out through a light trap. On the bench: a container of water with the sensor module. |
| Power (bench) | Laptop USB. |
| Rule | The two LED banks are **never on at the same time** (enforced in the hardware layer). |

### 3. Measurement principle (physics) and wavelengths

#### 3.1 Fluorescence

Pigments absorb light at one wavelength and re-emit part of the energy at a longer wavelength
(fluorescence). The emission is effectively instantaneous (nanoseconds). The sensor shines one
LED at a time and looks for light at the pigment's emission wavelength.

| Pigment | Found in | Absorbs (peak) | Emits (peak) | LED used | AS7341 channel that sees the emission |
|---|---|---|---|---|---|
| Chlorophyll-a | all algae and cyanobacteria | ~430 nm and ~665 nm (also well at 470 nm) | **~680–685 nm** | Blue 470 nm (direct), amber 593 nm (via phycocyanin, see below) | **F8 (680 nm)** – near-perfect match |
| Phycocyanin (+ allophycocyanin) | **cyanobacteria only** | ~615–620 nm (593 nm is on its short side) | **~645–650 nm** (allophycocyanin ~660 nm) | Amber 593 nm | F7 (630 nm) catches the short side; the long tail reaches F8 |

Reference channels (they see the LEDs' own light reflected back by the water and chamber):
**F3 (480 nm)** for blue, **F6 (590 nm)** for amber.

**Weak spots of this channel choice (stated honestly):**
- F7 (630 nm) is not centred on the phycocyanin peak (~650 nm), and it is only ~37 nm above the
  amber LED, so it also catches the LED's own long-wavelength tail.
- The AS7341 has no channel at 650–660 nm.
- Peak positions are typical literature values; they shift by a few nm with species and with
  live versus dead cells.

#### 3.2 Why "amber → F8" is the cyanobacteria signal (literature-based interpretation)

*Literature claims, to be verified and cited:*
- In cyanobacteria most chlorophyll-a sits in photosystem I, which fluoresces only weakly at
  room temperature. Their photosystem II is fed by the **phycobilisome** (phycocyanin-based
  antenna), which blue light hardly excites. So blue light gives cyanobacteria up to ~10× less
  chlorophyll fluorescence than green algae.
- Amber light is absorbed by phycocyanin, and the energy is passed on to chlorophyll, which then
  fluoresces at 680 nm. So **chlorophyll fluorescence under amber (F8 under amber)** is
  characteristic of cyanobacteria.
- Green algae such as chlorella have no phycocyanin. They fluoresce strongly under blue, and a
  little under amber (chlorophyll a and b absorb somewhat around 590–600 nm).

*Measured on the bench (section 9):* exactly this pattern was found. Spirulina raised F8/F6 under
amber by +160 … +734 %, but F8/F3 under blue by only +2 … +29 %. Chlorella raised F8/F3 under blue
by +72 … +93 % and F8/F6 under amber by only +32 … +51 %.

#### 3.3 Timing (literature-based)

- **No exposure time is needed before fluorescence appears** (nanosecond emission).
- But the *amount* of fluorescence depends on the cells' light history:
  - **First ~1 s of light (fluorescence induction, "Kautsky effect"):** in live cells
    chlorophyll fluorescence rises within milliseconds and changes for up to ~1 s.
  - **10–30 s:** dark-kept cyanobacteria are in a low-fluorescence "state 2" and switch to the
    higher "state 1" within 10–30 s of light; minutes of dark bring them back.
  - **Seconds to minutes:** strong blue-green light activates the orange carotenoid protein
    (OCP), which quenches phycobilisome fluorescence.
  - Lab practice for dark adaptation is 10–20 min.
- Consequences adopted in the design: fixed phase timing, a recommended wait of a few minutes
  in the dark after changing the sample, and a confirmation sweep run in two passes (the second
  in reverse order) so drift over time is visible.
- *Measured:* the dried, rehydrated powder showed **no induction effect**. The only change
  inside a lit phase was the amber LED losing 0.5–1.2 % of its output as it warms (seen equally
  in clean water).

### 4. Final system architecture (software)

```
┌───────────────────────── microcontroller ─────────────────────────────────────┐
│ BOAT:  boat main.cpp ──▶ BacteriaSensor.h  (the ONE file the boat team uses:   │
│                          pin settings + easy functions)                         │
│ BENCH: src/main.cpp ──▶ lib/bench_link/ (serial commands, JSON messages)       │
│                 │                                                               │
│                 ▼                                                               │
│   lib/BacteriaSensor/src/internal/   PORTABLE plain C (no Arduino):            │
│     bs_sensor  – LEDs, readings, test sequence state machine, calibration      │
│                  runs, confirmation sweep, flash record                         │
│     bs_detect  – diffs, ratio signals, thresholds, decision, vote (pure maths) │
│     bs_cal     – calibration statistics, checks, lookup / interpolation        │
│     bs_types.h – all types and constants;  bs_hw.h – hardware interface        │
│                 │                                                               │
│                 ▼  bs_hw.h                                                      │
│     bs_hw_arduino.cpp – the ONLY file with Arduino / Wire / LittleFS / Adafruit │
│                         AS7341 calls (ESP8266 and ESP32)                        │
└──────────────────────────────┬──────────────────────────────────────────────────┘
                               │ USB serial 115200 baud, JSON lines (bench only)
                               ▼
                 PC: gui/  (Python 3 + PySide6 bench test console)
```

Design rules that held through the whole project:
- **All analysis and the detection decision run on the microcontroller.** The PC console only
  displays and controls; it never computes, filters or judges sensor data.
- The **portable module** is plain C with no Arduino calls, no printing, no dynamic memory, no
  blocking waits (millis()-based state machines), integer maths only (the ESP8266 has no FPU).
  It talks to hardware only through the `bs_hw.h` interface. This made it (a) unit-testable on
  a PC with a fake hardware layer and (b) portable to the boat unchanged.
- The **serial protocol** (`docs/PROTOCOL.md`) is the only link between firmware and PC
  console, versioned (`proto` field), changed in the document first.
- Hardware facts (pins, PWM, driver polarity) live only in the hardware layer and the settings
  section of `BacteriaSensor.h`.

#### 4.1 The bench test console (PC)

Python 3 + PySide6 (Qt) + pyserial. Features (final):
- One **bar per AS7341 channel**, coloured like the wavelength it represents, with an outline
  and a badge when saturated; selectable top of scale (fraction of full scale) and log scale.
  *(Iteration 2: bars rescaled because at maximum gain and LED power the bench only reached about
  half of full scale.)*
- LED buttons and power sliders, gain buttons, single reading, streaming, LED cycle.
- Test buttons (single test, automatic test every 5 s, abort), a **detection banner** with the
  firmware's answer and its reasons, a "last test" table with all values.
- **Calibration** button with a progress bar and a **Calibration tab**: a gain × power grid per
  LED, coloured by status, with each point's threshold and its blank / noise values.
- **Sample label buttons** (clean water, spirulina low / high, chlorella low / high) and a
  free-text note box. Labels only go into the log; they are never sent to the firmware.
- **Session log file** `gui/logs/log_YYMMDD_hhmmss.txt`: every line from the device (JSON
  unchanged), every command sent, connect / disconnect events, labels and notes, each with a PC
  timestamp. The stored calibration table is requested at every connect, so each log contains
  the full calibration in use.
- A **simulated device** (`--fake`) imitating the firmware, so every GUI feature can be built
  and demonstrated without hardware.

#### 4.2 Tooling

- Firmware: PlatformIO, Arduino framework. Unit tests with PlatformIO's `native` environment and
  Unity (the C test framework), run on the PC with GCC.
- Final test count: **91 unit tests** in three suites (parser, detection maths, whole firmware
  on a fake board), including two regression tests that feed **real logged readings** through
  the rule.
- Compile check for the boat's Nano ESP32 (Arduino core for ESP32 v3/4) in a separate throwaway
  project that uses the library exactly as the boat team will.

### 5. Development timeline at a glance

All dates 2026. "fw" = firmware version, "proto" = serial protocol version.

| Date | Commit | fw / proto | What changed | Trigger |
|---|---|---|---|---|
| 25 Nov 15:41 | a5a358e | sketch | Initial repo: original single-file Arduino test sketch, plan and protocol drafts | – |
| 25 Nov 17:47 | 0f5d67d | 0.2.0 / 1 | Rewrite into portable module + hardware layer + bench layer; PC console created; one-sequence "blank"; count-threshold rule | Architecture for portability |
| 25 Nov (intermediate, not committed separately) | – | ~0.3 / 2 | Calibration in clean water (several runs, noise thresholds); "both LEDs" rule with retest; bar scaling | Amber reflection gave false positives |
| 25 Nov 20:07 | 9e51cee | 0.4.0 / 3 | **Full-grid calibration** (every gain × every power 10–100 %), stored in flash; calibration tab and progress bar | Spirulina gave "amber only"; wish to change settings freely and test at other settings |
| 25 Nov 21:39 | 07be027 | 0.5.0 / 4 | **Session log files**, sample labels; **confirmation sweep** over gains × powers with voting; `rise_*` diagnostic | Clean water drifted towards threshold, spirulina always "uncertain": need data |
| 25 Nov 23:27 | – | 0.5.0 | **Test session 1** (water, aluminium, dry powder, spirulina high / low) | – |
| 26 Nov 01:19 | 4abc05f | 0.6.0 / 5 | **Ratio-based detection**, power-only sweep, 75 % saturation limit, low-reflection check | Session 1 analysis: the rule detected reflection, not fluorescence |
| 26 Nov 13:34 | – | 0.6.0 | **Test session 2** (recalibration, water still / shaken, spirulina high / low) | – |
| 26 Nov 22:08 | – | 0.6.0 | **Test session 3** (chlorella high, chlorella trace, milky water) | – |
| 26 Nov 23:32 | – | 0.6.0 | **Test session 4** (spirulina + chlorella mixes) | – |
| 27 Nov 00:31 | 6400b20 | 0.7.0 / 6 | **Cyanobacteria decided by `chl_amber` alone**; moving-water check; clear + algae votes merged | Mixes came out "algae" / uncertain; goal redefined to "detect cyanobacteria" |
| 30 Nov 13:08 | – | 0.7.0 | **Test session 5** (short hardware check of 0.7.0) | – |
| 2 Dec 22:40 | 3754886 | 0.7.0 / 6 | Restructured into the **BacteriaSensor library** with one entry file; ESP32 support and compile test; LED polarity setting | Hand-over to the teammate writing the boat firmware |
| 3 Dec 17:19 | 1bd8592 | 0.7.0 / 6 | **Advanced library functions** for the companion app (live readings, per-run details, LED test, calibration grid); companion-app plan | Companion app design |

The detection algorithm has not changed since 0.7.0 (27 Nov). Later work only reorganised and
extended the interface around it.

### 6. Development iterations in detail

Each iteration: **problem → evidence → change → result**.

#### 6.0 Starting point: the original test sketch (before 25 Nov)

A single Arduino file (~300 lines) written to check that the hardware works: serial commands
for LEDs (`b`, `a`, `o`, `c` cycle, `+`/`-` power), single and continuous readings, gain up /
down, I2C scan, and a test sequence **dark → blue → dark → amber** printing the differences
(lit minus dark). It proved the approach worked (LEDs, PWM, AS7341 readings, gain), but it
mixed hardware, protocol and logic in one file and had no detection.

#### 6.1 Iteration 1 – architecture, PC console, first rule (fw 0.2.0, protocol 1)

**Change.**
- Split into three layers: a portable plain-C sensor module (measurement sequence, analysis,
  detection), a thin Arduino hardware layer, and a bench-only serial layer (commands and JSON
  messages). Unit tests on the PC with a fake hardware layer.
- Each test phase: LED on, wait 20 ms, average 4 readings. Signals: `diff = lit − dark`.
- A one-sequence **blank** in clean water (`B` command) subtracted from samples: `net = diff − blank`.
- First rule (placeholders): `chl = net F8 under blue`, `pc = net F7 under amber`,
  `ratio = pc / chl`; thresholds 200 counts each, ratio ≥ 40 %;
  `cyano` if pc and ratio high, `algae` if chl high and ratio low, `clear` if both low,
  `uncertain` if saturated or within ±10 % of a threshold.
- PC console: coloured channel bars, LED / sensor / test controls, detection banner, raw log,
  simulated device.

**Result (bench test by the team).** It ran, but it **reported bacteria in clean water**: the
amber LED's own light reflected into F7 and was read as phycocyanin.

#### 6.2 Iteration 2 – calibration and the "both LEDs" rule (intermediate firmware, protocol 2)

**Problem.** False positives from amber reflection; bars too large to read small signals.

**Change.**
- **Calibration in clean water:** several sequences (5) at the current settings. Per channel
  it stores the mean diff (the "blank": excitation light that leaks or reflects into each
  channel) and the run-to-run standard deviation (noise). Checks: light leak (dark Clear > 50 %
  of full scale), LED not seen (F3 / F6 < 30 counts), unstable (noise > 50 counts and > 10 %).
- **Thresholds from the calibration:** `max(30 counts, 5 × noise, 3 % of the blank level)`.
- **Team requirement: a detection needs a signal under both LEDs.** Blue shows "algae in
  general", amber shows "our bacteria"; amber without blue was treated as a likely false
  positive, so the firmware **retested** (up to 3 attempts) before answering
  `uncertain / amber_only`.
- Bars rescaled (top of scale selectable as a fraction of full scale, log scale option).

#### 6.3 Iteration 3 – full-grid calibration and the spirulina question (fw 0.4.0, protocol 3)

**Problem.** With dried spirulina in water the sensor **only detected under amber**. The team
also wanted to change gain / power without recalibrating, and to retest at other settings.

**Research (literature, by the AI assistant, to be cited):** the "amber only" result is
expected physics, not necessarily a sensor fault: blue excites cyanobacteria weakly (section
3.2). Other candidates: turbidity from powder scattering amber light into F7, dead / dried cells
fluorescing differently from live ones.

**Change.**
- **Calibration over the whole grid:** every gain (11) × every LED power 10, 20, … 100 % (10)
  = 110 steps × 5 runs, separately evaluated for blue and amber (**220 calibration points**),
  about 17 min estimated (**about 24 min measured on the bench**: 23:46→00:10 and 13:35→13:58). Each point has a status:
  `ok`, `saturated`, `ambient_light`, `weak`, `unstable`. When both LEDs saturate at a power,
  the higher powers at that gain are skipped. Powers between grid steps are interpolated.
- Stored as one ~9.3 kB record in flash (LittleFS file `/cal.bin`, with a header and checksum),
  loaded at boot; a failed or aborted calibration keeps the old one.
- Console: progress bar, Calibration tab with the grid and per-point details.

**Additional observation by the team:** in the spirulina container the water turned **blue**
and green material settled at the bottom. *Interpretation:* dissolved phycocyanin (water-soluble,
blue) leached out of the dried cells and the chlorophyll-containing cell material sank out of
view. Dissolved phycocyanin fluoresces under amber but has no energy transfer to chlorophyll.
This also pushes towards "amber only". Recommended practice: stir before testing, or test the
filtered blue liquid separately.

#### 6.4 Iteration 4 – logging, sample labels and the confirmation sweep (fw 0.5.0, protocol 4)

**Problem.** Clean water after a fresh fill drifted from "clear" towards the threshold;
spirulina always gave "uncertain", never "clear" but never a confident "cyano". There was no
recorded data to find out why.

**Change.**
- **Session log files** with every message and the full calibration; **sample label buttons**
  and notes so every reading in a log is tied to what was in the chamber.
- **Confirmation sweep:** a first result other than "clear" is repeated automatically at other
  settings: power 50 % and 100 %, each at the 3 most sensitive usable gains, in two passes (the
  second reversed, to reveal drift over time). Up to 13 runs, ~25 s. Each run votes (clear,
  algae, cyano, amber_only, near, invalid). Final answer: the majority if ≥ 50 % of runs gave an
  answer and ≥ 67 % of those agree, else `uncertain / inconsistent` or `few_valid`.
- Diagnostic `rise_*` (last minus first sample of a lit phase) to look for fluorescence
  induction in live cells (section 3.3).

#### 6.5 Test session 1 and the key analysis (25–26 Nov)

Session 1 (firmware 0.5.0) tested: water of an earlier fill against an older calibration, an
aluminium sheet, dry spirulina powder, then a new calibration on fresh water, water again,
spirulina "high" (stirred) and spirulina "low". Full data in section 9.2.

**What the data showed (measured):**
1. **The rule was detecting reflection, not fluorescence.**
   - About **6 % of the reflected blue light (F3) appears in F8**, and part of the amber light
     appears in F7. The old rule subtracted the clean-water blank in counts, so every change in
     how much light came back stayed in the "signal".
   - The **aluminium sheet came out "cyano"** (9 of 13 runs). The dry powder also came out
     "cyano". Water of a different fill gave "amber only".
2. **Ratios cancel reflection.** F8 ÷ F6 under amber was **0.018 for clean water of both fills,
   the aluminium sheet (unsaturated readings) and the dry powder**, but 0.049 for spirulina low
   (2.7×) and 0.138 for spirulina high (7.6×). The reflected light changed by up to 4× between
   targets; the ratio did not.
3. **Gain and LED power are linear and interchangeable.** 512x at 50 % read the same as 256x at
   100 % (e.g. F6 5108 vs 5100). So a sweep over gains *and* powers only repeated the same
   sensitivity levels, and a fixed count threshold meant the answer depended on gain × power:
   spirulina's net F8 was 17, 24, 47 and 91 counts at the four sensitivity levels against a fixed
   threshold of 30, which split the votes into "amber_only" and "cyano" and gave
   **"inconsistent"**, with perfect repeatability between passes.
4. **A refill changes reflection by ~15 %** (F3 per unit +14 %, F6 +19 % between the two fills)
   while the back-to-back calibration noise is only 0–13 counts, so the thresholds were far too
   tight for real-world variation; the ratios did not change between fills (0.0597 vs 0.0603).
5. **Hidden saturation:** at 512x / 50 % the aluminium read F6 = 14920 of 18000 without being
   flagged, while linear scaling predicts ~24000: the AS7341 goes non-linear (analog
   saturation) before its digital full scale.
6. Spirulina's amber ratios **rose ~16 % over 4 minutes** (pigment dissolving or cells moving
   into view). `rise_*` only showed the amber LED's warm-up loss (0.5–1.2 %), the same in water.
7. Blue barely excites spirulina (+6 / +18 % on F8 ÷ F3) but the aluminium moved that ratio
   +25 … +34 % → blue cannot separate cyanobacteria from shiny targets.

**Hypothesis (accepted by the team, partly unverifiable at that time):** detection must use
**ratios of a fluorescence channel to the channel that sees the LED's own reflected light**,
compared with the same ratio in clean water; the cyanobacteria signal is F8 under amber.
Proposed control tests: blue food dye (absorbs like phycocyanin, does not fluoresce), milk
(scatter), chlorella. Dye was never available; milk and chlorella were tested in session 3.

#### 6.6 Iteration 5 – ratio-based detection (fw 0.6.0, protocol 5)

**Change.**
- Three **ratio signals**, each as % rise over clean water at the same calibration point:
  - `chl_blue` = F8 ÷ F3 under blue (chlorophyll excited by blue),
  - `chl_amber` = F8 ÷ F6 under amber (chlorophyll excited through phycocyanin),
  - `pc_amber` = F7 ÷ F6 under amber (phycocyanin band).
- Thresholds in % (first guesses from session 1): `chl_blue` 40, `chl_amber` 50, `pc_amber` 40,
  each raised automatically where the calibration ratio is noisy (5 × relative noise).
- Rule: `cyano` = `chl_amber` and `pc_amber` above threshold; `pc_only` (F7 alone) = uncertain;
  `algae` = chlorophyll without the phycocyanin band; `clear` otherwise. "Near threshold" only
  if switching that signal would change the answer.
- **Sweep changed to LED power only** at the user's gain (30, 50, 70, 100 %, two passes → 9 runs,
  ~17 s). Team reasoning: gain and power are interchangeable for the readings, but more light is
  a real change for the sample (more to absorb), more gain is not.
- **Saturation at 75 % of full scale** (13500 counts) to catch analog saturation.
- **`low_reflection`**: if the sample sends back < 25 % of the clean-water light, no answer.
- A regression unit test with the real session-1 readings: aluminium, dry powder and both
  water fills → clear; spirulina low and high → cyano.

#### 6.7 Test sessions 2, 3 and 4 (26 Nov) – what they showed

Full data in sections 9.3–9.6. Summary of the team's observations and the measured evidence:

- **Session 2** (new calibration; clean water still / gently moved / shaken; spirulina high and
  low in several preparations):
  - Clean still water: always clear. Low spirulina (including "dirty-box" carry-over): 162 / 162
    runs cyano. **The ratio approach worked.**
  - **Too much powder confused it:** `chl_amber` was very strong (+246 … +304 %), but `pc_amber`
    did *not* grow with concentration (high +27 … +59 % vs low +48 … +89 %). In the first high
    sample it stayed below 40 → **"algae"** (wrong); in the 4-minute auto test it hovered at
    40–43 → 46 runs **"near threshold"**. *Interpretation:* phycocyanin absorbs strongly near
    620–630 nm and reabsorbs its own emission in dense samples (inner-filter effect), so F7 stops
    growing; F8 at 680 nm is outside that absorption band.
  - **Shaken clean water confused it** (never into "cyano"): F7 jumped (`pc_amber` up to +372 %)
    while F8 stayed flat, and the reflected light changed by 17–185 % between readings of one
    phase. *Interpretation:* moving surfaces and bubbles change the light path and the angle of
    light onto the sensor's interference filters, so F7 (close to the amber LED) catches more LED
    light. Still samples changed by ≤ 9 %.
- **Session 3** (chlorella high, chlorella trace, milky water):
  - **Chlorella high: algae in 171 / 171 runs**, `chl_blue` +72 … +93 %, `chl_amber` +32 … +51 %,
    `pc_amber` −7 … −1 % → no phycocyanin, as expected.
  - **Chlorella trace** (unwashed sensor moved to clean water): `chl_blue` steady at +29 … +36 %,
    below the 40 % threshold → clear (114 runs). A real but sub-threshold signal: the detection
    limit for green algae.
  - **Milky water** (milk added to water until almost white): sent back **~3× the light** of
    clean water, yet all ratios stayed small (`chl_amber` +0 … +2 %, `chl_blue` +19 … +20 %,
    `pc_amber` −30 %) → clear in 44 / 44 runs. **Confirms the ratio approach for turbid water.**
- **Session 4** (spirulina + chlorella mixed in one sample):
  - Mix high: `chl_amber` +212 … +252 % (cyanobacteria clearly present) but `pc_amber`
    +30 … +41 % → **0 of 37 final answers said cyano** (20 algae, 9 inconsistent, 8 near).
  - Mix low (carry-over): mostly cyano, but inconsistent at the end as `pc_amber` drifted down to 44.
  - **Requiring `pc_amber` was the remaining failure.**

#### 6.8 Iteration 6 – cyanobacteria first (fw 0.7.0, protocol 6) – the final rule

**Team decision (26 Nov 23:10):** the aim is cyanobacteria; other algae versus nothing does not
matter. **No "guard" against dense green algae**: a guard such as `chl_amber ≥ chl_blue` would
hide cyanobacteria in mixes dominated by green algae; a rare false positive in a very dense
green spot is acceptable because the boat samples many points and a person reviews the data.

**Change.**
- **`cyano` if and only if `chl_amber` ≥ 100 %** (threshold chosen between the highest
  non-cyanobacteria value, chlorella +51 %, and the lowest spirulina value, +160 … +169 %).
- `algae` (information only) if `chl_blue` ≥ 40 %, else `clear`. `pc_amber` is reported, not used.
- `near_threshold` only for `chl_amber` within ±10 % of its threshold.
- **Moving-water check:** the firmware records, per lit phase, the spread (largest − smallest
  of the 4 readings) of F3 and F6; spread > 15 % of the level (and > 5 counts) → `uncertain /
  moving`, the run gets no vote.
- Sweep only after `cyano` or `uncertain` (not after clear / algae, which both mean "no
  cyanobacteria"); clear and algae votes count together as "no cyanobacteria".
- Regression unit test with real session 2–4 readings: dense spirulina, both mixes → cyano;
  chlorella → algae; chlorella trace, milky water, clean water → clear; shaken water → moving.

#### 6.9 Test session 5 (30 Nov) – firmware 0.7.0 hardware check

Two unlabelled tests after flashing 0.7.0: the first had almost no LED light back (light back
0 %; likely the module out of the water or LEDs not reaching the chamber) and was correctly
answered `uncertain / low_reflection`; the second was clear (light back ~50 %). This only
confirms that the new firmware ran on the hardware; it is not a detection test.

#### 6.10 Iteration 7 – the BacteriaSensor library for the boat (2 Dec)

**Need.** The boat firmware is written by a teammate who should not need to understand the
sensor.

**Change (algorithm unchanged).**
- Everything moved into one self-contained library folder `firmware/lib/BacteriaSensor/`, to be
  handed over as a zip. The teammate uses **one file, `BacteriaSensor.h`**:
  1. hardware settings (LED pins, LED driver polarity `BACTERIA_LED_ON_LEVEL HIGH/LOW`, PWM
     frequency, I2C pins, whether to start I2C, calibration file name),
  2. measurement settings (gain, LED power; normally untouched),
  3. the result struct (`answer` = `BACTERIA_CYANO_FOUND` / `BACTERIA_NO_CYANO` /
     `BACTERIA_UNCERTAIN`, text, reason code, logging details),
  4. the functions (`bacteria_begin`, `bacteria_update`, `bacteria_start_test`,
     `bacteria_get_result`, blocking `bacteria_run_test`, calibration functions, status, stop).
- Guarantees: every started test produces exactly one result; a missing or failing sensor gives
  `UNCERTAIN / sensor_error` instead of hanging; "few_valid" is reported as the most common
  underlying reason (e.g. "moving").
- ESP32 support (ESP32 LEDC PWM for core v2 and v3+), compile-tested for the Arduino Nano ESP32
  (no warnings; ~16 % flash, ~21 % RAM). The compile test found a missing dependency (Adafruit
  BusIO) that would have broken the hand-over; fixed.

#### 6.11 Iteration 8 – functions for the companion app (3 Dec)

The companion app (section 11) needs a "Sensor page" for calibration and diagnosis. Added
section 5 ("ADVANCED") of `BacteriaSensor.h`: status snapshot for telemetry, live channel
readings (single reads and every phase of a test / calibration), per-run details of a test,
LED test, manual reading, gain / test-power changes, the calibration grid and point details,
clear calibration. All controls are refused while a test or calibration runs; an LED test never
changes how tests measure. The unit tests found and fixed one wrapper bug (a stale calibration
reading being handed out as the first reading of the next test).

### 7. The final algorithm, step by step (firmware 0.7.0, protocol 6)

#### 7.1 One measurement sequence ("run")

1. Four phases: **dark1 → blue → dark2 → amber**, LEDs off at the end.
2. Each phase: switch the LED (the other bank off first), wait **20 ms**, take **4 readings**
   (each two ~50 ms integrations), store the **average** per channel, plus per channel the
   **last − first** (`rise`) and **largest − smallest** (`spread`) of the 4 readings.
3. A reading ≥ **75 % of full scale** (13500 counts) marks the channel **saturated**.
4. A run takes about **2 s**. All timing is non-blocking (`millis()` state machines); each sensor
   read has a timeout (3 × expected + 100 ms).

#### 7.2 Calibration (clean water, once per setup)

- Grid: 11 gains × 10 powers (10–100 %), both LEDs at the same power in each step, 5 runs per
  step → one blue and one amber point per step (220 points).
- Per point and channel: **blank** = mean of `lit − dark`, **noise** = run-to-run standard
  deviation.
- Point status (first that applies): `saturated` (a run saturated), `ambient_light` (dark Clear
  > 50 % full scale), `weak` (F3 for blue / F6 for amber < 30 counts), `unstable` (F8 – and F7
  for amber – noise > 50 counts and > 10 % of its level), else `ok`.
- Higher powers at a gain are skipped once both LEDs saturate. Passed if each LED has ≥ 1 usable
  point. Stored in flash with a header and an FNV-1a checksum; loaded at boot; a failed or
  aborted calibration keeps the old one.
- Using it: a test at gain g and power p uses the points at (g, p); powers between steps
  interpolate the blank linearly and take the larger noise; no point below 10 % or if a needed
  point is not `ok` → `uncertain / no_cal_point`.
- Measured on the bench: 152–154 of 220 points usable; `weak` at the lowest gains / powers, no
  saturation even at 512x / 100 % in water (section 9.7).

#### 7.3 Signals

`diff = lit − dark` per channel. With the clean-water blank `b` at the same gain and power:

```
rise(num, den) = round( (num_sample / den_sample) / (num_blank / den_blank) × 100 ) − 100   [%]

chl_amber = rise(F8, F6)   under amber   ← THE cyanobacteria signal
chl_blue  = rise(F8, F3)   under blue    ← other algae (information)
pc_amber  = rise(F7, F6)   under amber   ← reported only
light_back_blue  = F3_sample / F3_blank × 100 %      light_back_amber = F6_sample / F6_blank × 100 %
moving_blue      = spread(F3) / F3 × 100 %           moving_amber     = spread(F6) / F6 × 100 %
```

All in 64-bit integer maths; a blank numerator below 1 count counts as 1.

#### 7.4 Thresholds

```
threshold = max( base, ceil( 5 × 100 × ( max(noise_num,1)/blank_num + max(noise_den,1)/blank_den ) ) )
base: chl_amber 100 %, chl_blue 40 %
```

Where few counts are available (low gain × power), the noise term makes the threshold rise
automatically (e.g. 10 counts → ≥ 51 %).

#### 7.5 Decision of one run (first rule that applies)

| # | Condition | Result |
|---|---|---|
| 1 | any channel saturated | uncertain / `saturated` |
| 2 | no calibration stored | uncertain / `not_calibrated` |
| 3 | no `ok` calibration point for this gain / power | uncertain / `no_cal_point` |
| 4 | light back (F3 or F6) < 25 % of clean water | uncertain / `low_reflection` |
| 5 | spread of F3 or F6 in its phase > 15 % (and > 5 counts) | uncertain / `moving` |
| 6 | `chl_amber` within ±10 % of its threshold | uncertain / `near_threshold` |
| 7 | `chl_amber` ≥ threshold | **cyano** |
| 8 | `chl_blue` ≥ threshold | algae (= no cyanobacteria, other algae seen) |
| 9 | otherwise | clear (= no cyanobacteria) |

#### 7.6 Confirmation sweep and vote

- After a first run that says `cyano` or `uncertain` (except `not_calibrated` and
  `low_reflection`), the test repeats at the **same gain** with both LEDs at **30, 50, 70, 100 %**
  (those with usable calibration points), then the same in reverse: up to **9 runs, ~17 s**.
- Votes: clear, algae, cyano, near, invalid. **Clear and algae count together as "no
  cyanobacteria".**
- Final: if < 50 % of runs gave an answer → uncertain / `few_valid`; if the largest of {cyano,
  no-cyano, near} has < 67 % of the answers → uncertain / `inconsistent`; otherwise that answer
  (no-cyano reported as algae if more algae than clear votes).
- Rationale: ratios do not depend on LED power, so a real signal gives the same answer at every
  power; the reversed second pass exposes drift.

#### 7.7 Every fixed number in the algorithm (and where it came from)

| Constant | Value | Origin |
|---|---|---|
| Cyanobacteria threshold (`chl_amber`) | 100 % | Between chlorella max (+51 %) and spirulina min (+160 %), sessions 1–4 |
| Other-algae threshold (`chl_blue`) | 40 % | Above non-fluorescent targets (aluminium up to +34 %, milk +20 %) |
| Noise factor | 5 × noise | Engineering choice |
| Near-threshold band | ±10 % | Judgement |
| Low-reflection limit | 25 % | Judgement |
| Moving limit | 15 % and > 5 counts | Still ≤ 9 %, shaken mostly 17–185 % (session 2) |
| Saturation | 75 % of full scale | Analog saturation seen at 14920 / 18000 (session 1) |
| Sweep | 30 / 50 / 70 / 100 %, 2 passes; vote 50 % valid, 67 % agree | Judgement |
| Calibration checks | 5 runs; ambient 50 %; weak 30 counts; unstable 50 counts and 10 % | Judgement |
| Timing | settle 20 ms, 4 samples / phase, ATIME 29 / ASTEP 599 | Sensor and LED behaviour |
| Channels | F8 & F7 signals, F3 & F6 references | Physics (section 3) |

There is **no built-in calibration profile**: the only clean-water reference is the one
measured on the device. What adapts to the hardware: the clean-water ratios (per gain and power)
and the noise part of each threshold. What does not adapt: the minimum thresholds and limits
above. All of them sit in three functions (`bs_detect_default_cfg`, `bs_cal_default_cfg`,
`bs_default_config`) plus `BS_SAT_PCT`.

### 8. How the testing was done (methods)

#### 8.1 Bench setup

- Sensor module (AS7341 + LED banks) in / at a container of water, closed against ambient light
  as far as the bench allowed (the calibration's ambient-light check passed in every session).
- D1 mini connected over USB to a laptop running the bench console. The team flashed the
  firmware and operated the console; the AI assistant never had access to the hardware.
- Typical settings used by the team: gain 64x or 128x, LED power 100 % for the first run (the
  sweep then covers 30–100 %); other settings were tried for diagnosis.

#### 8.2 Samples

| Sample | Preparation (as recorded in the team's notes) | Role |
|---|---|---|
| Clean water | Tap water; several fills ("old water", "new clean water") | Blank / negative |
| Aluminium sheet | A somewhat reflective aluminium sheet in front of the sensor | Strong non-fluorescent reflector |
| Dry spirulina powder | Powder itself (dry) | Dried-pigment control |
| Spirulina "high" / "low" | Dried spirulina powder stirred into water; "low" partly made by moving the unwashed sensor from a high-concentration container into clean water ("dirty-box" carry-over) | Cyanobacteria (positive) |
| Chlorella "high" | Dried chlorella in water; it settled at the bottom during the test | Green alga (negative for cyano) |
| Chlorella trace | Unwashed sensor moved from the chlorella container into clean water | Low-level green alga |
| Milky water | Milk added to water until almost white ("still mostly water") | Turbid, scattering, non-fluorescent |
| Spirulina + chlorella mix ("high" / "low") | Both powders in one sample; "low" = carry-over into clean water | Mixed bloom |

Not available / not done: blue food dye (absorbing, non-fluorescent control), live cultures,
real lake water, a reference instrument. Concentrations were not measured (no mass / volume
records), so "high" and "low" are relative labels only.

#### 8.3 Procedure

1. **Calibrate** in clean water (`z`, ~24 min measured) when the setup changed (sessions 1 and 2).
2. Put the sample in, set the **sample label** in the console, add a **note** for anything
   special (stirred, settled, shaken, "dirty sensor"), wait.
3. Run **single tests** (`t`) and/or **automatic tests** (`T`, every 5 s) for several minutes.
   Each test is 1 run, or 9 runs with the confirmation sweep.
4. Sometimes vary gain / power, stir or shake on purpose (to test robustness), and write a note.
5. Each session's log captured everything automatically.

#### 8.4 Analysis

- After each session the AI assistant parsed the log with Python scripts: per run it took the
  raw `lit − dark` values (`diff_blue`, `diff_amber`) and the calibration points in use (from the
  calibration dump in the same log), and computed ratios, rises, light back and within-phase
  change; it grouped runs into segments by time stamps, labels and notes.
- Hypotheses were formed from patterns across segments (section 6.5), then turned into firmware
  changes and checked against the next session.
- For this document all sessions were re-analysed with one script and every run was also
  **re-evaluated with the final rule** (section 9.8). For logs from older firmware the 75 %
  saturation limit was applied to the raw readings, and the moving check used `spread` where
  logged (protocol 6) and |`rise`| otherwise (a lower bound of the spread).

#### 8.5 Software verification

- **Unit tests (PC, GCC + Unity):** 91 tests in three suites. Detection maths (ratios,
  thresholds, every rule branch, votes), calibration statistics and checks, interpolation, the
  serial parser, the whole bench firmware on a simulated board (sequences, sweeps, calibration
  grid, flash storage, aborts, sensor failures, moving water, low reflection), and the
  BacteriaSensor library functions. Two tests replay **real logged readings** (25 Nov and 26 Nov)
  so every rule change is checked against bench data.
- **Builds:** D1 mini bench firmware (`pio run`), Nano ESP32 compile of the library examples
  (including the inverted-LED setting).
- **GUI:** headless runs against the simulated device with screenshots.

### 9. Test data and results

#### 9.1 Session overview

| Session | Date / time | Log file | Firmware | Calibration in use | Content | Runs |
|---|---|---|---|---|---|---|
| 1 | 25 Nov 23:27 – 26 Nov 00:29 | `log_261125_232725.txt` | 0.5.0 / proto 4 | older calibration, then a new one made 23:46–00:10 on fresh water | water (old fill), aluminium, dry powder, water (new cal), spirulina high, spirulina low | 189 |
| 2 | 26 Nov 13:34 – 14:44 | `log_261126_133419.txt` | 0.6.0 / proto 5 | new calibration made 13:35–13:58 | clean water (still, moved, shaken), spirulina high ×3 preparations, spirulina low ×2 | 345 |
| 3 | 26 Nov 22:08 – 22:58 | `log_261126_220820.txt` | 0.6.0 / proto 5 | the 13:58 calibration | clean water, chlorella high, chlorella trace, milky water | 334 |
| 4 | 26 Nov 23:32 – 27 Nov 00:08 | `log_261126_233237.txt` | 0.6.0 / proto 5 | the 13:58 calibration | clean water, spirulina + chlorella mix high, mix low | 648 |
| 5 | 30 Nov 13:08 – 13:11 | `log_261130_130837.txt` | 0.7.0 / proto 6 | the 13:58 calibration | hardware check, unlabelled | 2 |
| – | 25 Nov 21:38 | `log_261125_213833.txt` | – | – | empty (console opened and closed) | 0 |
| **Total** | | | | | | **1518 runs** |

A "run" is one dark–blue–dark–amber sequence. Runs within one test (up to 9) and consecutive
tests on the same sample are **not independent samples**; the number of distinct sample
preparations is small (roughly: 6–7 clean-water fills, 6 spirulina-in-water preparations,
1 dry powder, 1 aluminium, 2 chlorella, 1 milky water, 2 mixes).

#### 9.2 Session 1 in detail (the data behind the ratio approach)

**Absolute ratios** (mean over all unsaturated runs of each segment):

| Segment | F8/F3 under blue | F7/F6 under amber | F8/F6 under amber | Reflected blue (F3 per unit gain×power) | Reflected amber (F6 per unit) |
|---|---|---|---|---|---|
| Water, earlier fill (old calibration) | 0.0597 | 0.0564 | **0.0181** | 0.115 | 0.200 |
| Aluminium sheet | 0.0797 | 0.0314 | **0.0202** (0.018 unsaturated) | 0.388 | 0.847 |
| Dry spirulina powder | 0.0698 | 0.0376 | **0.0199** | 0.196 | 0.376 |
| Water, new calibration | 0.0603 | 0.0535 | **0.0181** | 0.131 | 0.238 |
| Spirulina high, stirred | 0.0711 | 0.1551 | **0.1379** (7.6×) | 0.137 | 0.200 |
| Spirulina low | 0.0638 | 0.0873 | **0.0494** (2.7×) | 0.117 | 0.191 |

**Other measured facts from session 1:**
- **Linearity:** 512x/50 % equals 256x/100 % (water F6 5108 vs 5100; spirulina F3 3494 vs 3542).
  Doubling gain or power doubles every channel (within a few %; gain steps are not exactly 2×).
- **Repeatability:** pass 1 and pass 2 of a sweep agreed within 1–2 %; four sweeps on spirulina
  high gave identical votes. Calibration noise: 0–13 counts.
- **Leakage:** ~6 % of reflected blue (F3) appears in F8; the amber LED tail appears in F7
  (F7/F6 ≈ 0.054 in water).
- **Refill effect:** reflected light +14 % (blue) / +19 % (amber) between two water fills; ratios
  unchanged (0.0597 → 0.0603; 0.0181 → 0.0181). The old calibration had F7/F6 = 0.044 versus
  0.054 for the water then in the chamber, so water was judged "amber only" against it.
- **Old-rule failure mechanism:** spirulina high net F8 under blue at the four sensitivity
  levels: 17 (128x/50 %), 24 (128x/100 % = 256x/50 %), 47 (256x/100 % = 512x/50 %), 91 (512x/100 %),
  against a fixed 30-count threshold → 6 "cyano" vs 7 "amber_only" votes → "inconsistent".
- **Analog saturation:** aluminium at 512x/50 %: F6 = 14920 (83 % of full scale) without a flag,
  where 256x/100 % read 18000 (full scale) and linear scaling predicts ~24000.
- **Drift:** spirulina high, 512x/100 %: F7/F6 0.143 → 0.166 and F8/F6 0.127 → 0.149 over ~4 min
  while reflected amber fell 3 %.
- **Within-phase change (`rise`):** reflected amber (F6) dropped 0.5–1.2 % during each lit phase in
  every sample including water (LED warming); no fluorescence induction seen in the powder.
- **Old firmware answers:** aluminium final "cyano"; dry powder "cyano" / "clear"; water old fill
  "clear" / "inconsistent"; spirulina high 5 × "inconsistent"; spirulina low "amber_only" / "clear".

#### 9.3 Per-segment results, all sessions (ratio rises recomputed from raw data)

Values: **min / median / max** over runs with a usable calibration point. "Firmware of the day" =
what the firmware version used in that session answered. "Final rule" = re-evaluation with
firmware 0.7.0 (section 9.8).

| Segment | Runs | `chl_amber` % | `chl_blue` % | `pc_amber` % | Light back blue / amber % | Firmware of the day (final answers) | Final rule (runs) |
|---|---|---|---|---|---|---|---|
| S1-A water, earlier fill (old cal) | 33 | −8 / 0 / 2 | −7 / −6 / −4 | 27 / 28 / 30 | 96 / 91 | 7 clear, 2 inconsistent | 33 clear |
| S1-B aluminium sheet | 13 | −2 / −1 / 2 * | 25 / 25 / 26 * | −37 / −37 / −35 * | 320 / 401 | **1 × cyano** (9 of 13 runs cyano) | 7 clear, 6 saturated |
| S1-C dry spirulina powder | 20 | −2 / 10 / 12 * | 10 / 10 / 12 * | −19 / −14 / −13 * | 161 / 169 | 1 cyano, 3 clear | 18 clear, 2 saturated |
| S1-D water, new calibration | 13 | −3 / 0 / 1 | −2 / 1 / 3 | −1 / 0 / 2 | 100 / 101 | 13 clear | 13 clear |
| S1-E spirulina high, stirred | 69 | 589 / 658 / 734 | 15 / 18 / 22 | 170 / 190 / 216 | 106 / 85 | 5 × inconsistent | **69 cyano** |
| S1-F spirulina low | 41 | 160 / 172 / 176 | 5 / 6 / 9 | 60 / 64 / 67 | 90 / 81 | 3 amber_only, 2 clear | **41 cyano** |
| S2-A clean water (cal fill, still / moved) | 7 | −1 / 1 / 2 | −3 / 1 / 7 | −10 / −3 / 18 | 98 / 107 | 7 clear | 7 clear |
| S2-B spirulina high, 1st | 18 | 257 / 285 / 295 | 17 / 22 / 25 | 27 / 29 / 32 | 84 / 94 | **2 × algae** (wrong) | **18 cyano** |
| S2-C spirulina low (carry-over) | 27 | 175 / 233 / 267 | 3 / 10 / 14 | 48 / 81 / 89 | 82 / 81 | 3 cyano | **27 cyano** |
| S2-D spirulina high, 2nd | 27 | 246 / 269 / 279 | 19 / 21 / 29 | 50 / 53 / 59 | 68 / 83 | 3 cyano | **27 cyano** |
| S2-E spirulina high, 4-min auto | 100 | 267 / 290 / 375 † | 15 / 21 / 24 † | 40 / 44 / 80 † | 68 / 88 | 5 cyano, 5 near, 1 inconsistent, 1 low_reflection | **99 cyano**, 1 low_reflection |
| S2-F spirulina low, re-dipped | 135 | 169 / 215 / 225 | 2 / 6 / 10 | 48 / 57 / 63 | 64 / 72 | 15 cyano | **135 cyano** |
| S2-G new clean water, still + shaken | 31 | −19 / 1 / 3 † | −4 / −1 / 6 † | 5 / 7 / 115 † | 100 / 100 | 12 clear, 1 pc_only, 2 low_reflection | 18 clear, **11 moving**, 2 low_reflection |
| S3-A clean water (old fill) | 2 | 0 / 0 / 1 | −3 / −2 / 0 | 10 / 10 / 11 | 78 / 84 | 2 clear | 2 clear |
| S3-B chlorella high | 171 | 32 / 41 / 51 | 72 / 77 / 93 | −7 / −3 / −1 | 65 / 81 | 19 algae | 171 algae (no cyano) |
| S3-C chlorella trace | 114 | 14 / 17 / 21 | 29 / 31 / 36 | 8 / 10 / 13 | 68 / 68 | 114 clear | 114 clear |
| S3-D clean water | 3 | −3 / −2 / 0 | 8 / 8 / 11 | −18 / −17 / −17 | 80 / 95 | 3 clear | 3 clear |
| S3-E milky water | 44 | 0 / 1 / 2 | 19 / 19 / 20 | −30 / −29 / −29 | **300 / 257** | 44 clear | 44 clear |
| S4-A clean water (sanity) | 9 | −1 / 1 / 1 | 7 / 8 / 8 | −15 / −15 / −15 | 82 / 94 | 9 clear | 9 clear |
| S4-B mix high | 333 | 212 / 239 / 252 | 51 / 56 / 70 | 30 / 35 / 41 | 70 / 78 | **20 algae, 9 inconsistent, 8 near — 0 cyano** | **333 cyano** |
| S4-C mix low (carry-over) | 306 | 193 / 221 / 237 | 24 / 29 / 34 | 31 / 46 / 50 | 60 / 70 | 28 cyano, 5 inconsistent, 1 algae | **306 cyano** |
| S5 0.7.0 hardware check | 2 | −7 (valid run) | 14 | 22 | 49 / 54 (valid run) | 1 low_reflection, 1 clear | same |

\* valid (unsaturated) runs only. † valid runs only (the excluded runs were moving water or the
one low-reflection disturbance; with them included S2-E reached `chl_amber` 2167 % on the
disturbed run and S2-G `pc_amber` 372 %, `chl_blue` −54 … +66 %).

#### 9.4 The separation: `chl_amber` by sample type (all sessions, valid runs)

| True sample | Valid runs | min | 5th pct | median | 95th pct | max |
|---|---|---|---|---|---|---|
| Clean water (all fills, still) | 85 | −19 | −8 | 0 | 2 | 3 |
| Non-fluorescent targets (aluminium unsaturated, milky water) | 51 | −2 | −1 | 1 | 2 | 2 |
| Dry spirulina powder | 18 | −2 | −2 | 10 | 12 | 12 |
| Chlorella (high and trace) | 285 | 14 | 15 | 39 | 46 | **51** |
| — threshold — | | | | **100** | | |
| Spirulina in water (all preparations) | 416 | **160** | 172 | 260 | 685 | 734 |
| Spirulina + chlorella mixes | 639 | **193** | 209 | 231 | 246 | 252 |

The gap between the highest non-cyanobacteria value (+51 %) and the lowest cyanobacteria value
(+160 %) is about 3×; the threshold of 100 % sits roughly in the geometric middle.

For comparison, the other two signals do **not** separate cyanobacteria:
- `chl_blue`: spirulina +2 … +29 %, aluminium +25 … +34 %, milky water +19 … +20 %, chlorella
  +29 … +93 %.
- `pc_amber`: spirulina +27 … +216 % (dense samples as low as +27 %), shaken clean water up to
  +372 %, water against an older calibration +27 … +30 %.

#### 9.5 Within-phase change of the reflected light (basis of the moving check)

| Condition | Within-phase change of F3 / F6 (spread or |rise|, % of level) |
|---|---|
| Still samples (all sessions, every sample type) | typically 0–2 %, maximum observed ~9 % (sample just after the sensor was put in) |
| Clean water while shaken (session 2) | mostly 17–185 %; a few shaken runs only 4–6 % |

All 11 shaken runs above the limit are classified `moving` by the final rule; the few shaken
runs below the limit had `chl_amber` ≤ +12 % and are correctly "no cyanobacteria". **Shaking never
produced a false "cyano" with any firmware version** (its `chl_amber` stayed −33 … +12 %).

#### 9.6 Time effects

- Spirulina high (session 1): amber ratios +16 % over ~4 min (section 9.2).
- Spirulina high auto test (session 2): after a disturbance (one run with only 16 % amber light
  back), `pc_amber` fell from +80 % to ~+42 % within a minute and then crept up to +48 %;
  `chl_amber` stayed +267 … +304 %.
- Mix low (session 4): `pc_amber` drifted from +50 % to +44 % over ~15 min; `chl_amber` from
  +237 % to +193 %, always far above 100 %.
- Recommendation adopted: let the sample settle 1–2 min after filling / stirring, keep it still.

#### 9.7 Calibration data

| Calibration | Made | Usable points (blue / amber, of 110 each) |
|---|---|---|
| Older calibration (before session 1) | before 25 Nov 23:27 | 72 / 80 |
| Session 1 | 25 Nov 23:46 – 26 Nov 00:10, fw 0.5.0 | 72 / 80 |
| Session 2 (used in sessions 2–5) | 26 Nov 13:35 – 13:58, fw 0.6.0 | 74 / 80 |

Status grid of the session-2 calibration (`o` usable, `w` too weak; columns = power 10 … 100 %):

```
gain    blue         amber
0.5x    wwwwwwwwww   wwwwwwwwww
1x      wwwwwwwwww   wwwwwwwwww
2x      wwwwwwwwwo   wwwwwwoooo
4x      wwwwoooooo   wwwooooooo
8x      wwoooooooo   wooooooooo
16x     wooooooooo   oooooooooo
32x     oooooooooo   oooooooooo
64x     oooooooooo   oooooooooo
128x    oooooooooo   oooooooooo
256x    oooooooooo   oooooooooo
512x    oooooooooo   oooooooooo
```

No point saturated in water even at 512x / 100 % (F6 there ≈ 11700 counts, 65 % of full scale).

Example blanks (session-2 calibration, clean water, `lit − dark` counts, channels F1…F8, Clear, NIR):

| Point | Blank | Noise (sd) |
|---|---|---|
| Blue, 64x, 100 % | 39, 848, 983, 81, 36, 28, 48, 56, 1192, 24 | 0, 1, 1, 0, 0, 0, 0, 0, 1, 0 |
| Amber, 64x, 100 % | 23, 20, 46, 21, 596, 1454, 93, 27, 609, 47 | 0, 0, 0, 0, 1, 1, 0, 0, 1, 0 |
| Blue, 128x, 100 % | 77, 1684, 1948, 161, 72, 57, 94, 112, 2349, 48 | 0, 2, 2, 0, 0, 0, 0, 0, 2, 0 |
| Amber, 128x, 100 % | 45, 40, 91, 42, 1183, 2896, 184, 53, 1197, 92 | 0, 0, 0, 0, 1, 2, 0, 0, 1, 0 |

Clean-water ratios from these: F8/F3 ≈ 0.057, F8/F6 ≈ 0.018, F7/F6 ≈ 0.064 (blue light leaking
into F8 and amber light into F7 are the "blanks" the ratios correct for).

Representative sample readings (`lit − dark`, 128x, 100 %, F1…F8, Clear, NIR):

| Sample | Under blue | Under amber |
|---|---|---|
| Clean water | 69, 1591, 1600, 127, 60, 49, 83, 99, 2085, 35 | 43, 38, 90, 41, 1211, 2731, 147, 50, 1284, 96 |
| Chlorella high | 51, 1240, 1276, 109, 52, 40, 78, **133**, 1871, 38 | 38, 33, 77, 36, 1000, 2331, 145, 62, 1116, 86 |
| Spirulina high (dense) | 47, 1299, 1337, 103, 49, 38, 72, 92, 1773, 33 | 45, 40, 87, 44, 1127, 2544, 229, **180**, 1327, 105 |
| Mix high | 63, 1321, 1378, 119, 55, 45, 82, **125**, 1892, 41 | 41, 38, 81, 39, 1020, 2304, 195, **143**, 1186, 98 |

(Bold: F8, the chlorophyll channel. Under amber, F8 of spirulina and the mix is ~3× clean water
relative to F6; chlorella's F8 rises mainly under blue.)

#### 9.8 Retrospective evaluation of the final rule over every logged run

Every run of sessions 1–5 re-evaluated with the final rule (0.7.0), per run:

| True sample | Runs | cyano | no cyanobacteria (clear / algae) | uncertain (reason) |
|---|---|---|---|---|
| Clean water | 98 | **0** | 85 | 11 moving (shaken), 2 low_reflection |
| Non-fluorescent targets (aluminium, milky water) | 57 | **0** | 51 | 6 saturated |
| Dry spirulina powder | 20 | **0** | 18 | 2 saturated |
| Chlorella (high, trace) | 285 | **0** | 285 (171 algae, 114 clear) | – |
| Spirulina in water | 417 | **416** | 0 | 1 low_reflection |
| Spirulina + chlorella mixes | 639 | **639** | 0 | – |
| Hardware check (unlabelled) | 2 | 0 | 1 | 1 low_reflection |

**Every valid run on a cyanobacteria sample says cyano (1055 / 1055); no valid run on any other
sample says cyano (0 / 439).** Uncertain answers appear only for physical reasons (saturation,
moving water, almost no light back), never as "near threshold" or "inconsistent".

**Important caveat:** this is an *in-sample* evaluation. The 100 % threshold, the moving limit
and the saturation limit were chosen by looking at this same data. It shows the rule is
consistent with everything measured; it is **not** an independent validation. See section 10.

#### 9.9 How the firmware's answers evolved on the same kinds of sample

| Sample | Rule v1–v4 (counts, both LEDs) | v5 (ratios, cyano = `chl_amber` + `pc_amber`) | v6 final (cyano = `chl_amber`) |
|---|---|---|---|
| Clean water, other fill | drifts to threshold / amber_only | clear | clear |
| Aluminium sheet | **cyano** (false positive) | clear | clear |
| Dry powder | **cyano** / clear | clear | clear |
| Spirulina low | amber_only / uncertain | cyano | cyano |
| Spirulina high (dense) | inconsistent | **algae / near threshold** | cyano |
| Chlorella | (not tested) | algae | no cyano (algae) |
| Milky water | (not tested) | clear | clear |
| Spirulina + chlorella mix | (not tested) | **algae / inconsistent** | cyano |
| Shaken clean water | (not tested) | pc_only (uncertain) | moving (uncertain) |

### 10. Discussion, limitations and threats to validity

**What the results support (measured):**
- Normalising each fluorescence channel by the channel that sees the LED's own reflected light
  removes the effect of reflection, turbidity, water level, LED drift, gain and power (aluminium
  3–4× brighter, milky water 3× brighter, refills ±15 %: all stayed "no cyanobacteria").
- F8 under amber (`chl_amber`) separated cyanobacteria-containing samples (+160 % and up) from
  everything else tested (+51 % and below) with a ~3× gap, in every session and at every gain and
  power used.
- The measurement itself is highly repeatable (1–2 % between passes, calibration noise of a few
  counts).

**Limitations (to be stated in the report):**
1. **Dried commercial powders, not live cultures or lake water.** Live cells may fluoresce
   differently (and show fluorescence induction, which the powder did not). Dried spirulina also
   leaches dissolved phycocyanin into the water.
2. **Thresholds tuned on the same data they are evaluated on** (in-sample). No independent test
   set exists. A new session with fresh preparations, ideally by someone not involved in tuning,
   would be the proper validation.
3. **Few independent samples.** 1518 runs, but only a handful of distinct preparations per
   sample type; runs within a test are correlated.
4. **No concentrations.** "Low" and "high" are relative; no detection limit in cells / ml or
   µg/L was measured. The cyanobacteria signal does not scale linearly with concentration
   (self-absorption in dense samples). The sensor answers presence / absence only.
5. **One sensor, one chamber, one bench.** The blanks depend on the exact geometry; the boat's
   chamber needs its own calibration. The thresholds may need retuning there.
6. **Known accepted edge case:** amber also excites green-algae chlorophyll a little (chlorella
   high +51 %); a much denser green bloom could approach 100 % and be reported as cyanobacteria.
   Accepted by the team (wide-area sampling, human review).
7. **Green algae detection limit:** a chlorella trace (+29 … +36 % on `chl_blue`) stays below the
   40 % threshold; the blue threshold cannot go much lower because non-fluorescent targets
   reached +34 %. Not a requirement.
8. **Moving water gives no answer** (by design). The sample must be still and dark; on the boat
   this means measuring while stopped, with a settling time of 1–2 min.
9. **Saturation limit (75 %) is a single bench observation**; reading the AS7341's analog
   saturation flag in the hardware layer would be more rigorous.
10. **Blue-food-dye control not done** (absorbing but non-fluorescent sample). The milk test
    covers scattering, not colour.
11. **Literature claims** in sections 3.2 and 3.3 need proper citations.

### 11. Integration into the boat and the companion app

#### 11.1 The BacteriaSensor library (what the boat firmware uses)

- Folder `firmware/lib/BacteriaSensor/` (zip for the boat team): `src/BacteriaSensor.h` (the only
  file to edit / include), `src/BacteriaSensor.c` (thin wrapper), `src/internal/` (algorithm and
  hardware layer, never edited), `examples/boat_main.cpp`, `examples/sensor_page_main.cpp`,
  `README.md`, `library.json` / `library.properties` (installs Adafruit AS7341 and BusIO).
- Basic use: `bacteria_begin()` in `setup()`, `bacteria_update()` every loop,
  `bacteria_start_test()` → `bacteria_get_result(&r)` (or blocking `bacteria_run_test()`),
  `bacteria_run_calibration()` once in clean water.
- Result: `answer` (`BACTERIA_CYANO_FOUND`, `BACTERIA_NO_CYANO`, `BACTERIA_UNCERTAIN`), `text`,
  `reason` (`moving`, `not_calibrated`, `no_cal_point`, `saturated`, `low_reflection`,
  `near_threshold`, `inconsistent`, `few_valid`, `sensor_error`, `busy`, `timeout`),
  `other_algae`, `cyano_signal_pct`, `cyano_threshold_pct`, `algae_signal_pct`,
  `light_back_pct`, `runs`, `runs_cyano`, `duration_ms`.
- Advanced (companion-app Sensor page): `bacteria_get_status`, `bacteria_get_reading`,
  `bacteria_read_now` / `bacteria_run_reading`, `bacteria_set_led`, `bacteria_set_gain`,
  `bacteria_set_test_power`, `bacteria_get_run`, `bacteria_get_calibration_summary`,
  `bacteria_get_calibration_point`, `bacteria_clear_calibration`, name helpers.
- Compiles for the Arduino Nano ESP32 (pin names D5 / D6 / A4 / A5 are translated to GPIOs by
  the board core); untested on Nano ESP32 hardware at the time of writing.

#### 11.2 Companion app (planned, separate project)

Decisions made with the team (3 Dec):
- **Local desktop app built with web technology:** Python backend (FastAPI) + JavaScript frontend
  (Vite), packaged as one executable (PyInstaller) that opens the default browser. No server
  deployment, no offline maps (OpenStreetMap tiles online; the app must still work without them).
- **Bluetooth LE only**, handled by the Python backend (`bleak`), because the main browser
  (Firefox / Zen) has no Web Bluetooth. A compatibility point for the report: the UI runs in any
  browser (Firefox, Zen, Chrome, Edge, Safari); Bluetooth depends only on the PC's OS (Windows
  10/11, macOS, Linux with a BLE adapter).
- **Safety model:** the boat boots **disarmed**; the app **arms** and **starts** it (with
  confirmation); an **E-stop** button on every page (one click, re-sent until confirmed). **Losing
  Bluetooth does not stop an armed boat** – it continues autonomously and logs to its SD card;
  only an explicit E-stop (or the boat's own switch) stops it. Recommended boat-side limits
  (geofence, maximum mission time) because the app cannot reach the boat out of range.
- Pages: Mission (map, route drawing, upload, arm / start / E-stop), Telemetry, Sensor
  (calibration and diagnosis using the telemetry stream plus LED test / manual reading / test run
  / calibration buttons), Runs (download a run with a completeness check, review; stretch goal:
  **bacteria map overlay** – sample points coloured by the boat's answer over the route and track).
- **Bluetooth throughput estimate:** telemetry ~0.5 kB/s, sensor readings ≤ 1 kB/s in bursts,
  calibration table ~45 kB once, a 1-hour run ~0.2–0.5 MB to download (1–4 min) — well within a
  conservative 2–5 kB/s BLE link.

### 12. Open questions and future work

- Independent validation session with fresh preparations (and ideally live cultures).
- Blue-food-dye control; repeated clean-water fills without recalibration.
- Read the AS7341 analog-saturation flag instead of the 75 % limit.
- Measure a detection limit (dilution series with known mass per volume).
- Hardware test of the library on the Nano ESP32 and the custom PCB; calibration in the boat's
  real chamber; retune thresholds there if needed.
- Settling / dark-adaptation time before a test on the boat.
- Companion-app protocol (message list, chunked transfers) with the boat team.

### 13. Glossary

| Term | Meaning |
|---|---|
| Run / sequence | One dark1 → blue → dark2 → amber measurement (~2 s) |
| Test | One user-requested measurement: 1 run, or 9 runs with the confirmation sweep |
| diff | lit minus dark reading of a channel (removes ambient light and sensor offset) |
| Blank | Mean diff of a channel in clean water at a given gain and power (from the calibration) |
| net | diff minus blank (counts) – used by the old rule, now only reported |
| Ratio rise | (sample ratio ÷ clean-water ratio − 1) × 100 %, e.g. `chl_amber` |
| `chl_amber` | Rise of F8 ÷ F6 under amber: the cyanobacteria signal |
| `chl_blue` | Rise of F8 ÷ F3 under blue: chlorophyll excited by blue (green algae) |
| `pc_amber` | Rise of F7 ÷ F6 under amber: the phycocyanin band (reported only) |
| Light back / refl | Reflected LED light (F3 or F6) of the sample as % of clean water |
| Spread / moving | Largest − smallest of the 4 readings in a phase, % of level |
| Saturated | A reading ≥ 75 % of full scale (13500 of 18000) |
| Gain index | 0–10 for 0.5x … 512x |
| Power / duty | LED PWM duty cycle in % |
| Calibration point | Blank + noise + status for one LED at one gain and one power |
| Confirmation sweep | Automatic repeat of a test at 30 / 50 / 70 / 100 % power, two passes |
| Vote | What one run of a test said; the final answer comes from the votes |
| Full scale (fs) | Largest possible count: (ATIME+1)·(ASTEP+1) = 18000 |
| fw / proto | Firmware version / serial protocol version |

### 14. Appendices

#### 14.1 Repository map (final)

```
CLAUDE.md                         project rules for the AI assistant
docs/PLAN.md                      design plan and decisions (kept current)
docs/PROTOCOL.md                  bench serial protocol, version 6
docs/PROJECT.md                   wider project background
docs/companion_app_CLAUDE.md      rules / plan for the companion-app project
docs/DEVELOPMENT_REPORT.md        this file
firmware/platformio.ini           envs: d1_mini (bench), native (unit tests)
firmware/src/main.cpp             bench firmware glue (Serial ↔ bench app)
firmware/lib/bench_link/          bench protocol: bl_parse, bl_json, bl_app
firmware/lib/BacteriaSensor/      the boat library (see 11.1)
  src/BacteriaSensor.h/.c         the one interface + thin wrapper
  src/internal/bs_sensor.c/.h     sequence / calibration / sweep state machines, flash record
  src/internal/bs_detect.c/.h     signals, thresholds, rule, vote
  src/internal/bs_cal.c/.h        calibration statistics, checks, lookup
  src/internal/bs_types.h         types and constants
  src/internal/bs_hw.h            hardware interface
  src/internal/bs_hw_arduino.cpp  Arduino / AS7341 / LittleFS implementation
firmware/test/                    Unity tests: test_parse, test_detect, test_bench (+ fake_hw)
gui/sensor_console/               PC bench console (PySide6): main_window, channel_bars, cal_view,
                                  session_log, serial_link, fake_device, protocol
gui/logs/                         session logs (the test data)
```

#### 14.2 Serial protocol 6 examples (bench only)

```
→ t                                                    (start a test)
← {"t":"reading","seq":3,...,"src":"test","phase":"amber","led":"amber","duty":100,"gain":"128x",
   "fs":18000,"sat":[0,...],"ch":[...10]}             (one per phase)
← {"t":"test","seq":19,"kind":"sample","run":9,"runs":9,"pass":2,"gain":"128x","fs":18000,
   "duty":{"blue":30,"amber":30},"n":4,"sat":false,"dark1":[...],"blue":[...],"dark2":[...],
   "amber":[...],"diff_blue":[...],"diff_amber":[...],"net_blue":[...],"net_amber":[...],
   "rise_blue":[...],"rise_amber":[...],"spread_blue":[...],"spread_amber":[...]}
← {"t":"detect","test_seq":19,"state":"cyano","label":"Cyanobacteria likely",
   "why":{"chl_amber":231,"chl_amber_min":100,"chl_blue":58,"chl_blue_min":40,"pc_amber":34,
   "refl_blue":70,"refl_amber":80,"move_blue":0,"move_amber":2,"cal":true,"run":9,"runs":9,
   "pass":2,"gain":"128x","duty_blue":30,"duty_amber":30,"run_state":"cyano"},
   "votes":{"clear":0,"algae":0,"cyano":9,"near":0,"invalid":0}}
→ z                                                    (calibrate; then per step:)
← {"t":"calpt","led":"blue","gain":"64x","duty":50,"status":"ok","min_pct":40,
   "blank":[...10],"sd":[...10]}
← {"t":"cal","src":"run","ok":true,"label":"Calibration passed: 154 of 220 points usable",...}
```

Protocol history: v1 single blank; v2 calibration + retest; v3 full calibration grid (`calpt`,
`k`); v4 confirmation sweep, votes, `rise_*`, 1536-byte lines; v5 ratio signals, power-only
sweep, 75 % saturation, `low_reflection`; v6 cyano from `chl_amber` alone, `spread_*`,
`move_*`, `moving`, clear + algae votes merged.

#### 14.3 Session log format

Tab-separated text, one line per event: `pc_time  sample_label  kind  text`, where kind is
`RX` (device line, JSON unchanged), `TX` (command sent), `LABEL`, `NOTE`, `INFO` (connect /
disconnect), `WARN` (receive problems). Header lines start with `#`. Flushed after every line.

#### 14.4 Team notes recorded in the logs (verbatim, selection)

- S1: "dry spirulina" · "for before and next. First from one before that was just a somewhat
  reflective aluminium sheet" · "seems that high power values cause issues" · "calibrating on
  water" · "problem with high usage seems to be resolved" · "mixed now, deposits should be low
  for the first tests at least" · "it seems that it consistently gives undertain results. But
  it's at least consistent with it." · "seems to consistently get uncertain with a contaminated
  mostly clean water too. That might be good"
- S2: "moved water" · "no signal even with water being moved" · "this is better but the it's
  Spirulina so it should be detecting the cyanobacteria" · "ok so for lower ammounts it detected
  it" · "good, I shaked it a bit for this run" · "this is for the high ammount. This is good" ·
  "seems to be somewhat consistent" · "I put it back in the contaminated water from before. This
  will have a higher concentration thatn the previous low" · "this is new clean water" · "i shook
  the water a bit" · "it seems that if the water is shaking there are issues." · "no shaking is fine"
- S3: "old clean water" · "it stayed put for a bit. The algea seems to deposit" · "that's the
  correct thing. This is good" · "changed the sensor to clean water but didn't wash, water is not
  contaminated" · "I added milk"
- S4: "sanity check" · "this sample has both spirulina nad chlorella mixed in" · "I've taken the
  sensor from the previous water to clean water. It's contaminated with both bacteria"


---

# Part C. The companion app: how the code works

## C1. Purpose, requirements and how each is met

The companion app is the operator's tool for the boat. It lets the operator plan a route on a
map, upload it, then arm, start and emergency-stop the boat. Live telemetry is shown while the
boat is in Bluetooth range. The operator can calibrate and diagnose the bacteria sensor, and
afterwards download a run and review it on a map. It is a **proof of concept**: clarity,
safety, reliability on the demo day and honesty about limits matter more than features,
range or scale.

| # | Requirement (from the project's rules) | Where it is met | How it is verified |
|---|---|---|---|
| R1 | Runs on the team's laptops; Firefox / Zen is the main browser, Chrome and Edge must work | Plain web UI; Bluetooth lives in the Python backend because Firefox has no Web Bluetooth | Manual tests in Firefox first; no browser hardware APIs in the code |
| R2 | The boat boots **disarmed** and never moves while disarmed | BoatLink mode `idle` at start-up; `boatlink_may_drive()` only true in `mission` | BoatLink unit tests; simulator tests (`test_sim_boat.py`) |
| R3 | **Arm** = one explicit click, only with a route on the boat; never automatic, never on reconnect | `state/rules.ts` (`canArm`), hub never sends arm by itself | Vitest `rules.test.ts`; pytest hub tests (reconnect sends nothing) |
| R4 | **Start** only once the boat *reports* armed, with one confirmation showing the route | `rules.ts`, `startdialog.ts` (the only dialog) | Vitest; manual |
| R5 | **E-STOP** visible on every page, one click, no dialog, re-sent until the boat confirms; shows when it cannot reach the boat | E-STOP in the top bar (outside the pages); the backend owns the re-send (`hub.py`, every 0.5 s, same id) | pytest `test_estop.py`; Vitest; **measured on the real board: confirmed in 118 ms** |
| R6 | Losing Bluetooth does **not** stop an armed boat | BoatLink: the link state is not part of the mode rules; simulator: keeps driving out of range | Simulator tests; protocol rule section 7 |
| R7 | Show the boat's real arm state, never what the app last sent | The store keeps only what the boat reported (`tel.arm`) | Vitest `store.test.ts` |
| R8 | A route is never half sent / half stored | Route in numbered chunks with length + CRC-32; the boat replaces its route only after all checks | pytest `test_upload.py`; BoatLink tests; measured upload on hardware |
| R9 | A run download is complete only when every chunk, the length and the CRC match | `hub.py` download logic, `runs_store.py`; 300-byte piece check | pytest `test_runs.py` (27 tests); **hardware: failure found, fixed, re-tested** |
| R10 | Every message to and from the boat is logged unchanged with a PC timestamp | `session_log.py` (flushed per line) | pytest `test_session_log.py`; the logs used in Part D |
| R11 | The app never judges sensor data | Sensor page and Runs map show `says` / `text` / `reason` from the boat | Code review rule; the heat map is labelled "visualisation, not measured" |
| R12 | Works without internet (no map tiles at the lake) | Map drawn with vector layers and div icons only; fonts bundled | Manual test with tiles blocked |
| R13 | Every feature also works against the simulated boat | `boat_link/sim.py` + `sim/` behind the same interface as `ble` | All automated tests use the simulator |
| R14 | Data in the user's Documents folder; routes as GeoJSON; runs as JSON Lines; exports GeoJSON / GPX / CSV | `paths.py`, `routes_store.py`, `runs_store.py`, `run_export.py` | pytest |

## C2. Architecture

### C2.1 Why a local web app with a Python backend

- **Design / decision (3 Dec):** the UI is web technology (TypeScript, built with Vite)
  because maps (Leaflet + OpenStreetMap) and UI work are easiest there. It runs **locally**:
  the browser only ever talks to `http://127.0.0.1:<port>`.
- **Bluetooth is in the Python backend** (library `bleak`), not in the browser. Firefox
  (the developer uses Zen, a Firefox variant) has no Web Bluetooth and Mozilla does not plan
  it. With Bluetooth in the backend the UI works in every browser, and Bluetooth only
  depends on the operating system (Windows 10/11, macOS, Linux with a BLE adapter).
- One way to run it: the **desktop executable** (PyInstaller). It starts the backend and
  opens the app in the default browser. That makes two processes (backend + browser), which
  is fine.
- **No wired link (decided 7 Dec):** a USB serial link to a D1 mini test board was planned
  first. The ESP32-S3 dev board arrived before it was needed, so the app uses Bluetooth LE
  from the start. USB only powers the board and shows debug output.

### C2.2 Processes and data flow

```
 ┌──────────── browser tab(s) ────────────┐
 │ main.ts shell, pages, Store (reducer)  │
 │ connection.ts: one WebSocket + REST    │
 └──────────────┬─────────────────────────┘
                │ envelopes (JSON): rx / tx / link / estop / upload / download / status …
                ▼
 ┌──────────── backend (FastAPI + uvicorn, one asyncio event loop) ────────────────┐
 │ server.py   REST + /ws, Origin check, serves the built frontend                 │
 │ hub.py      joins link ↔ log ↔ browsers; command ids; E-stop re-send; session    │
 │             (hello → auth → time); route upload; run download; reconnect         │
 │ session_log.py  every line in / out, unchanged, flushed                          │
 │ routes_store / runs_store / run_data / run_export / geocode / paths / launch     │
 │ boat_link/  base.py (interface)  ├─ sim.py → sim/boat.py, sensor.py, runs.py     │
 │                                  └─ ble.py → bleak → Bluetooth LE adapter        │
 └─────────────────────────────────────────────────────────────────────────────────┘
```

- **One asyncio event loop.** Bluetooth I/O, WebSockets and timers are all async, so nothing
  blocks. Bad or unknown messages go to the log and never crash the app.
- **Envelopes are not the boat protocol.** The browser ↔ backend messages wrap it. The
  backend forwards each boat message with its raw line and a PC timestamp, plus link
  events. The browser sends commands *without* ids and the backend adds the id. This keeps
  the ids unique when two browser tabs are open, and lets the backend re-send an E-stop
  even when the page is closed.
- **The backend owns everything that must survive a page reload:** the E-stop re-send, the
  route upload, the run download, the latest sensor messages (replayed to a page that
  reconnects) and the route last uploaded.

### C2.3 Repository layout

```
CLAUDE.md                     rules for the AI assistant (safety, protocol, code style)
docs/PLAN.md                  design, decisions, milestones (kept current)
docs/PROTOCOL.md              app ↔ boat contract, protocol v1 (Appendix B)
docs/PROJECT.md               background of the wider boat project
docs/ui-concept/              UI concept v3: static HTML mock-ups of every screen
backend/
  protocol.py                 every protocol v1 name, line limits, encode / decode, key, CRC, chunking
  app/  __main__.py launch.py paths.py session_log.py hub.py server.py
        routes_store.py geocode.py run_data.py runs_store.py run_export.py
  boat_link/  base.py sim.py ble.py
  sim/  boat.py sensor.py runs.py geo.py
  tests/  15 files, pytest
  requirements.txt            pinned dependencies
frontend/
  src/main.ts styles.css
  src/api/   protocol.ts envelopes.ts connection.ts runs.ts
  src/state/ store.ts sensor.ts stale.ts rules.ts
  src/route/ model.ts geo.ts checks.ts fence.ts coverage.ts coords.ts files.ts
  src/ui/    dom.ts help.ts menu.ts splitter.ts panes.ts tile.ts says.ts topbar.ts statusbar.ts format.ts
  src/pages/ mission/ telemetry/ sensor/ runs/
  *.test.ts next to the code (Vitest)
firmware/
  platformio.ini              envs: esp32s3_devkitc (bench), nano_esp32 (final board), native (tests)
  lib/BoatLink/               the boat side of protocol v1
  lib/BacteriaSensor/         copy of the sensor library (Part B)
  src/main.cpp                bench "boat" sketch for the dev board
  test/test_boatlink/         35 Unity tests on the PC with a fake board
desktop/  launcher.py BoatCompanion.spec build.py README.md
server/   Dockerfile README.md      (+ render.yaml and .dockerignore in the root)
```

About 22 000 lines of Python, TypeScript and C/C++ are tracked in git (tests and the
BacteriaSensor copy included), plus the later uncommitted work.

## C3. Protocol v1: the app ↔ boat contract

The full text is in Appendix B. This section explains the design and the reasons for it.

### C3.1 How it was made

- The team member who built the app and the sensor also designed the protocol and the
  boat-side library (BoatLink). A teammate puts BoatLink into the navigation firmware.
- A temporary protocol (`temp-1`) was used while the UI was built against the simulator
  (4–6 Dec). Protocol v1 was **agreed on 6 Dec 2026** after three rounds of proposals. The
  app and the simulator switched to it in milestone M9, and `temp-1` was deleted (it is in
  the git history).
- Rule: change `PROTOCOL.md` first, then both sides. A breaking change bumps `proto`.
  Adding an optional field does not. On 7 Dec the wired link was dropped and the dev-board
  pins were added. No message changed.

### C3.2 Transport and framing

- **Bluetooth LE, Nordic UART Service (NUS):** one service with an RX characteristic (app →
  boat, write) and a TX characteristic (boat → app, notify). NUS is a de-facto standard
  "serial port over BLE". It is supported by phone apps such as nRF Connect, which helps
  debugging.
- **One JSON object per line**, ending in `\n`, ASCII only, compact. Every message has a type
  field `t`. JSON was chosen because the sensor bench already used JSON lines, it is readable
  in the logs, and unknown fields can be ignored (forward compatible).
- **Line limits: 768 bytes boat → app, 256 bytes app → boat.** BLE packets are small (20
  bytes at worst, about 240 usually). Both sides treat the link as a byte stream and
  collect bytes up to `\n`. The app writes with response, so its packets arrive in order.
- **CRC-32** (zlib / Ethernet) for routes and run files, with the test vector `123456789` →
  `cbf43926` in both test suites.

### C3.3 Session and shared key

Bluetooth LE has no password by default. Anyone in range with a free phone app could connect
and send `arm`. Protocol v1 therefore uses a **challenge–response with a shared key**:

1. The app sends `hello`. The boat answers with a random 16-hex-digit `nonce`.
2. The app sends `auth` with `mac` = the first 16 hex digits of HMAC-SHA256(key, nonce).
3. The boat checks it. Until then it accepts only harmless commands (hello, auth, ping, time,
   run listing / download, sensor status) **and `estop`: E-stop is never locked.**

The key (`SPRO3G11D`) is built into the app and BoatLink and is never typed. **Honest
limit:** the key is in the source code, so this keeps out strangers with a phone app, not
someone who has read the code. A product would use BLE pairing with a passkey (an encrypted
link). It was not used because pairing on Windows with `bleak` is unreliable, and a stale
pairing after re-flashing could lock the team out on the demo day.

### C3.4 Commands, ids and acknowledgements

- Every command carries an increasing integer `id`. The boat answers **every** command with
  exactly one `ack` (`ok` true, or false with a `why`), at once.
- **Re-sending is safe:** the boat remembers the answers to the last 8 commands. A repeated
  `id` + `t` gets the same `ack` but is **not done again**. This is what makes the E-stop
  re-send (every 0.5 s until acknowledged) harmless.
- 17 refusal reasons (`no_route`, `no_sd`, `no_fix`, `outside_fence`, `armed`, `busy`,
  `checksum`, `locked`, …). The app shows them inline and never as a pop-up.
- **Arm without a GPS fix:** indoors there is no fix, so `arm` is refused `no_fix`. The app
  then shows a checkbox "Arm without GPS fix (indoor test)". With it ticked, the next Arm
  sends `no_fix_ok`. The box clears itself after arming, on disconnect and after 30 s.

### C3.5 The safety state machine (kept by BoatLink)

| `mode` | `arm` | May drive | Meaning |
|---|---|---|---|
| `idle` | disarmed | no | at start-up, after `disarm`, after the end point |
| `ready` | armed | no | armed, waiting for `start` |
| `mission` | armed | **yes** | following the route; carries on when the link drops |
| `stopped` | disarmed | no | after `estop`, a geofence breach or the boat code's own stop |

Transitions: `arm` (idle/stopped → ready; needs a route, a working SD card, a GPS fix inside
the geofence, a sensor that is not busy) → `start` (ready → mission; a run file is opened on
the SD card) → `mission_done` at the end point (→ idle, disarmed) or `disarm` (→ idle) or
`estop` / geofence / boat stop (→ stopped). **Losing the link changes nothing.**

**Design / decision:** the rules live in **one place, BoatLink**, so the app and the boat
code cannot disagree about them and the navigation code cannot forget one. The navigation
code only has to obey `boatlink_may_drive()` in every loop. The E-stop is noticed inside the
Bluetooth receive handler, so `boatlink_may_drive()` is already false before the next
`loop()`.

### C3.6 Telemetry

`tel` every 0.5 s while connected: time + clock source (`gps` / `app` / `boot`), arm state,
mode, position + fix, heading, speed, battery, stored route id, next target, number of
samples, SD card OK. Why 0.5 s: the position stays fresh, and the app sees within about
1.5 s that the boat went out of range. It does not delay an E-stop, which acts on arrival and
is confirmed by its `ack` (about 0.1 s measured).

### C3.7 Routes

The route text is `{"start":[lat,lon],"wp":[[…]…],"end":[lat,lon],"fence":[[…]…]}` with 6
decimals (about 0.1 m). The upload is `route_begin` (id, number of pieces, length, CRC) →
`route_chunk` × n (at most 160 bytes each, so a line always fits in 256) → `route_end`. Each
step waits for the `ack` of the one before. `route_end` checks that every piece is there,
that length and CRC match, that start / end exist, that the fence has ≥ 3 corners and that
every point is inside the fence. **Only then** does it replace the stored route, which is
also kept in flash. **A route is never half stored.** There is no fixed waypoint limit:
memory is reserved from the size in `route_begin` (8 bytes per point), and the boat refuses
`too_big` if there is not enough.

### C3.8 Bacteria sensor messages

The messages carry the BacteriaSensor library's own structs (Part B section 11.1), so BoatLink
passes them on unchanged:

| `t` | From | Content |
|---|---|---|
| `sensor` | `bacteria_status_t` | found, busy, testing, calibrating, progress, calibration stored / covers the settings, LED state, gain, test power, full scale |
| `reading` | `bacteria_reading_t` | one AS7341 reading: 10 channel counts, saturation flags, phase, LED, gain (live only, at most 4 per second) |
| `srun` | `bacteria_run_t` | one run of a test: what it said and why, the three signals and their thresholds, light back, movement, the four phases' raw counts |
| `sample` | `bacteria_result_t` + position | the final answer of a test (`says` = cyano / algae / clear / uncertain, `text`, `reason`, signal, threshold, runs, duration) at the boat's position |
| `cal`, `calpt` | calibration summary and points | the 11 × 10 status grid per LED, and per point the threshold, blank and noise |

Sensor commands (`s_led`, `s_read`, `s_test`, `s_cal`, `s_stop`, `s_set`, `s_get`) make the
boat **measure when asked**. They do not change what is sent. They are refused while armed
(`armed`) and while the sensor is busy.

### C3.9 Runs on the SD card and the download

- A **run** is everything from `start` to the end of the mission. BoatLink writes it to
  `/runs/<id>.jsonl` on the SD card, flushed every second, **also out of range**: a header
  line (`run`), the route (`run_wp`, `run_fence`), every `tel`, `event`, `srun` and `sample`,
  and a final `run_close` with the number of lines. The run id is `r` + the UTC start time
  (e.g. `r261207_214046`).
- **No SD card, no mission:** the card holds the only complete record, so `arm` and `start`
  need it.
- An **index** file lists every run with its length and CRC. A run left open by a power cut
  is added at the next start with `done:false`.
- **Download:** `run_get` (with `from` to resume) → `run_chunk` pieces of exactly 300 bytes
  (the last 1–300), each a JSON string → `run_end` with the number of pieces, length and
  CRC-32. The app marks a run complete only when everything matches.

## C4. Backend (Python 3.11+, FastAPI, uvicorn, bleak)

### C4.1 Starting it: `app/__main__.py`

```
python -m app --sim          simulated boat (development, safe any time)
python -m app --ble          the real boat over Bluetooth LE (--ble-name, --ble-address)
python -m app --demo         online demo: simulated boat only, all interfaces, port from $PORT
options: --data-dir PATH  --port N (default 8765)  --sim-fast N  --sim-dropouts  --open
```

It builds the link (`SimLink` or `BleLink`), the session log, the `Hub` and the FastAPI app,
then runs uvicorn on 127.0.0.1. `--open` is the desktop way (`launch.py`): it uses the
bundled frontend, picks port 8765 or the next free one, opens the default browser once the
backend answers, and reuses a backend that is already running instead of starting a second.
`--demo` refuses `--ble` and `--open`. That way the online demo can never reach hardware.

### C4.2 `protocol.py`: one module for every name

Every message type, field, command, refusal reason, event and limit of protocol v1 is a
constant here. It is mirrored by `frontend/src/api/protocol.ts`. The module also holds:

- `encode(msg)`: compact ASCII JSON + `\n`, refusing a line over the limit.
- `decode(line)`: returns a message or a problem (`bad_json`, `no_type`, `too_long`). It
  never raises.
- `auth_mac(nonce)`: the HMAC of section C3.3, tested with the protocol's test values.
- The route text, the chunking (160-byte pieces), CRC-32 and the 300-byte run piece size
  (`RUN_PIECE`).
- The allowed fields of every command the browser may send (`COMMAND_FIELDS`). Anything
  else from the browser is dropped.

### C4.3 The link: `boat_link/`

`base.py` defines `BoatLink`, the **only** interface to the boat: `connect()`,
`disconnect()`, `send(message)`, and events to listeners (`LinkConnected`,
`LinkDisconnected`, `LinkMessage`, `LinkBadLine`, `LinkError`). It also holds the shared
line decoding: bytes are collected up to `\n`, a line is decoded, and a bad line becomes a
`LinkBadLine` event, never an exception. Two implementations:

- **`sim.py` – `SimLink`:** passes encoded lines to and from the simulated boat in the same
  process, delivered on the next event-loop turn "as on a wire". It can go out of range
  (`set_in_range(False)`, the `--sim-dropouts` option: 45–120 s in range, 5–15 s out). Out of
  range, lines are lost in both directions, exactly as over a radio.
- **`ble.py` – `BleLink`:** the real boat.
  - It scans for the name `Sentinel` (or an address) for 5 s, connects (15 s timeout) and
    asks for a fresh GATT table on every connect. Windows caches it, and a re-flashed board
    could otherwise be misread.
  - It subscribes to the NUS TX notifications and joins the packets into lines.
  - It writes with response, in pieces of MTU − 3 bytes (at least 20).
  - A disconnect from the boat side becomes `LinkDisconnected`.
  - **No pairing:** the app never pairs with the boat. The tests use a fake scanner and a fake
    client, never real Bluetooth.

### C4.4 The hub: `app/hub.py` (the heart of the backend)

The hub joins the link, the session log and every connected browser:

- **Logging:** every line to and from the boat goes into the session log unchanged, at the
  moment it passes.
- **Forwarding:** every boat message is sent to every browser as an `rx` envelope with the
  raw line, the decoded message and the PC time. Link events are forwarded too.
- **Commands:** a browser sends `{"kind":"cmd","t":"arm","args":{…}}`. The hub checks that
  `t` is one of the commands a browser may send (ping, arm, start, disarm, estop, runs, the
  sensor commands) and keeps only that command's fields. It then adds the next id, sends the
  command and tells the sender which id it got.
- **Session setup** on every connect: `hello` → `auth` (with the key) → `time` (the PC's
  UTC time). It is retried every 3 s while the boat does not answer. The browsers see
  `session: starting / ready / failed`.
- **Automatic reconnect** with a visible state. A failed connect is reported every 15th
  attempt (about every 30 s), so the log does not fill up.
- **Nothing is ever armed or started except by a user action.** The only command re-sent
  after a reconnect is an E-stop that the user pressed and the boat has not confirmed yet.
- **E-stop:**
  - One press creates a new id. The hub sends it every 0.5 s (same id) until the boat's
    `ack` arrives.
  - The states pushed to every browser are `sending` → `confirmed`, or `unreachable` while
    the link is down. The press is kept and goes out the moment the link is back.
  - Pressing again while unconfirmed sends it again at once.
  - The backend never refuses an E-stop.
- **Route upload** (`POST /api/route/upload`): `route_begin`, every `route_chunk`, then
  `route_end`, each waiting up to 2 s for its `ack`, at most 3 sends with the same id. Progress
  goes out as `upload` envelopes; the REST call returns the final result. After success the
  hub keeps the route (`boat_route` envelope). The Live view can then draw the route that is
  really on the boat, and the Plan view can tell whether the plan on screen is that route.
- **Run download** (`POST /api/runs/{id}/download`):
  - The hub sends `run_get` with `from` = the first missing piece and collects the
    `run_chunk`s. Chunks go into the log but not to the browsers; a `download` envelope
    reports progress every 25 chunks.
  - The download stops after 5 s without a chunk. Partial chunks are kept on disk
    (`partial.json`), so it resumes from the first missing piece, even after a restart.
  - **Complete only when** every piece arrived and the joined text has the boat's length and
    CRC-32.
  - Since 14 Dec: **a piece of the wrong length is dropped and asked for again** (every
    piece but the last must be exactly 300 bytes), and a wrong total length drops only the
    last piece. Only a CRC mismatch with full-length pieces throws everything away (it cannot
    tell which piece is wrong). See Part D for why.
- **Sensor cache:** the latest sensor state, calibration and the last 50 samples are kept and
  replayed to a page that (re)connects, so a reload shows the sensor at once.
- **Notes and labels** from the Telemetry page go into the log (`NOTE`, `LABEL`). The label
  is never sent to the boat: it records what the operator had in the chamber.

### C4.5 The web server: `app/server.py`

| Endpoint | Purpose |
|---|---|
| `GET /api/status` | snapshot: link, session, log file, version, sim / ble / demo |
| `WS /ws` | the live envelopes, both ways |
| `POST /api/route/upload` | upload a route (returns the final result) |
| `GET /api/routes`, `GET /api/routes/{file}`, `PUT /api/routes/{name}` | saved routes (GeoJSON) |
| `GET /api/geocode?q=` | place search through OpenStreetMap Nominatim (at most 1 request / s, cached, identifying User-Agent) |
| `GET /api/runs`, `GET /api/runs/{id}` | stored runs, one run's data for review |
| `POST /api/runs/{id}/download` | download a run from the boat (or resume) |
| `POST /api/runs/import?name=` | import an SD card run file |
| `GET /api/runs/{id}/export/{kind}` | GeoJSON, GPX, telemetry CSV, samples CSV |
| `POST /api/runs/{id}/open` | open the run's folder in the file manager (not in the online demo) |
| `POST /api/sim/range`, `/api/sim/speed`, `/api/sim/boat`, `GET /api/sim/sd/{id}` | simulator controls: out of range, time factor, GPS fix / SD card on or off, save a simulated SD file |
| `/` | the built frontend (`frontend/dist`) |

**Security point worth a sentence in the report:** any web page open in the browser can send
requests to `localhost`, and browsers do not apply CORS to WebSockets. A malicious page could
otherwise arm the boat. So the WebSocket and every endpoint that can act on the boat check the
`Origin` header. Only the app's own pages (and the Vite dev server) are accepted; scripts and
tests send no Origin. In `--demo` the site's own address is also accepted (same-site check:
the Origin's host equals the `Host` header).

### C4.6 Session log: `app/session_log.py`

One file per backend start, `logs/log_YYMMDD_hhmmss.txt`, modelled on the sensor rig's
console log:

```
# Boat companion app <version>, protocol 1
# link: ble (Bluetooth boat 'Sentinel')            ← or "sim": simulator logs are never mistaken for real ones
# pc_time_utc	label	kind	text
2026-12-07T21:39:57.983Z	unlabelled	TX	{"t":"estop","id":42}
2026-12-07T21:39:58.102Z	unlabelled	RX	{"t":"ack","id":42,"cmd":"estop","ok":true}
```

Kinds: `RX` (from the boat, unchanged), `TX` (to the boat, unchanged), `INFO` (link and app
events), `WARN` (bad data), `NOTE`, `LABEL`. Flushed after every line, so a crash loses
nothing. These logs are the evidence in Part D.

### C4.7 Routes, runs and exports

- `routes_store.py`: saves routes as GeoJSON in `routes\`, with safe file names and atomic
  saves (write a temporary file, then rename).
- `run_data.py`: reads a run file (JSON Lines) into route, track, samples, events and the
  close record. A damaged line is counted and skipped. It shows the boat's own record and
  judges nothing.
- `runs_store.py`: one folder per run (`runs\<id>\run.jsonl`, `meta.json`, `partial.json`
  for an unfinished download). It handles SD card imports (up to 50 MB; 5 MB in the online
  demo) with safe ids.
  - An SD file is **complete** when its last line is `run_close` and the line count in it
    matches.
  - Importing the same run twice is recognised by id and CRC.
  - A download started after an SD import of the same run replaces it once a chunk arrives
    (the newest action wins).
- `run_export.py`: GeoJSON (route, fence, track, samples), GPX (route + track), telemetry CSV,
  samples CSV. Exports are also written into the run's folder.

## C5. The simulated boat (`backend/sim/`)

**Purpose:** every feature must work without hardware. The simulator imitates the boat's
**behaviour** (states, rules, refusals, timing, link loss) with canned or random data. It
does **not** reimplement the navigation or the detection algorithm. It speaks exactly
protocol v1, as lines: `SimBoat.receive(line)` → lines out.

- **`boat.py` – `SimBoat`** (firmware name `sim-3`):
  - Session with nonce and key check; the last 8 acks remembered.
  - The mode rules and every refusal of section C3.5, including `no_fix`, `no_sd` and arm
    without a fix.
  - Route upload with the same checks as BoatLink. It has 400 kB of "memory" (`too_big`
    beyond that).
  - When a route is stored, the boat is placed at its start (as if carried there).
  - On a mission it drives straight legs at 1.5 m/s (a waypoint counts as reached within
    1 m). Simulated time can run 1–100× faster (`--sim-fast`, or buttons in the Live view);
    `spd` is then the real-time speed, so it matches the map.
  - It disarms itself at the end point. It stops on a geofence breach or on lost GPS, heads
    for the end without an SD card, and stands still while sampling.
  - The battery drains slowly (0.002 %/s idle, 0.02 %/s on a mission).
  - Telemetry every 0.5 s.
  - `set_gps` / `set_sd` (also `POST /api/sim/boat`) switch the fix or the SD card off, to
    try the refusals.
- **`sensor.py` – `SimSensor`:** canned AS7341 counts in clean water (blue and amber light
  per channel, dark levels), full scale 18000, saturation at 75 %.
  - A test is 4 phases of 0.5 s (simulated). After a `cyano` or `uncertain` first run it
    makes the confirmation runs at 30 / 50 / 70 / 100 % and back.
  - A calibration walks the 11 × 10 grid (0.4 s per step, about 45 s at ×1).
  - On the bench, a test gets a random hidden "bloom level" (clean / algae / bloom /
    borderline). On a mission the boat samples every 30 s, and the level comes from canned
    bloom patches about 100 m across at its position.
  - The answer is **read from that hidden level, not computed**.
  - Readings go out at most 4 per second, as on the boat.
- **`runs.py` – `SimRun`:** the simulated SD card. Every mission is recorded (the newest 20
  are kept), also out of range, in the real run-file format with an index, length and CRC.
  A download sends about 60 pieces per second (≈ 18 kB/s, about what BLE manages) and stops
  when the link drops.
- **`geo.py`:** flat-earth geometry (distance, bearing, point in polygon). Routes are small,
  so this is accurate enough.

**Note for the report:** the simulator's refusal rules for the sensor (on a mission, busy) and
its geofence reaction were a guess at the boat's behaviour. They were later matched to
BoatLink, which defines them.

## C6. Frontend (TypeScript, Vite, Leaflet; no UI framework)

### C6.1 Structure

- **No framework.** The views are small classes that build their DOM elements once (with a
  20-line helper `h("button", {class: "btn", onclick: go}, "ARM")`) and update them from the
  store. This keeps the code readable for students and the bundle small.
- `main.ts`: the shell. It holds the top bar (tabs, boat state, E-STOP), the four pages (by
  URL hash `#mission`, `#telemetry`, `#sensor`, `#runs`), the status bar and a 0.5 s tick
  for the stale timers. Pages are built once and only hidden when you switch, so the map,
  its zoom and the plan being edited survive a page change.
- `api/connection.ts`: **the only module that talks to the backend.** It holds one WebSocket
  with automatic reconnect, sends commands and matches their answers, and makes the REST
  calls.
- `state/store.ts`: the app's picture of the boat, built **only** from what the backend
  forwards. `reduce(state, envelope) → state` is a pure function, which is easy to test. The
  Store notifies the views. It keeps the last 1000 messages and up to 20 000 track points.
- `state/sensor.ts`: a pure reducer for the sensor messages (state, latest reading, current
  test's runs, last 50 samples, calibration).
- `state/stale.ts`: after 3 s without telemetry, values are greyed out with their age.
- `state/rules.ts` (**the UI safety rules, pure and tested**):
  - **Arm** is possible only with a known route on the boat, never while the link is down,
    and never automatically. After a `no_fix` refusal the "arm without GPS fix" box appears
    for 30 s.
  - **Start** only once the boat *reports* armed, and it asks once.
  - **Disarm** is one click while armed.
  - **E-STOP** is always pressable. Its label shows what the boat confirmed: "E-STOP SENT
    (re-sending…)" until the `ack` arrives; "E-STOP PENDING: can't reach the boat" while the
    link is down; "E-STOP CONFIRMED" for 5 s, then "STOPPED" until the boat is armed again.
    With no link and no press it shows "boat out of reach".
  - The Mission view switches to Live when the boat reports ARMED, never back by itself.
  - The mission outcome (complete / E-stop / geofence / disarmed) comes from the boat's
    event.

### C6.2 Mission page (plan, upload, arm, start, live)

**Plan view:**
- Leaflet map with OpenStreetMap tiles ("© OpenStreetMap contributors" shown; never
  prefetched). Only vector layers and div icons are used, so route, boat and samples are
  still drawn without tiles (at the lake).
- A checklist with three steps:
  1. **Start and end points.**
  2. **Route:** add, drag, insert and delete waypoints. Or **Cover area:** draw a polygon,
     choose the line spacing (default 10 m) and Generate back-and-forth lines. The lines run
     in the direction that needs the fewest of them and start at the corner nearest Start.
     Options: criss-cross (also at +90°, +45°, +135°) and repeated passes.
  3. **Geofence:** "Auto-generate" puts a polygon around every route point that contains a
     circle of radius *margin* (default 20 m) and takes the convex hull of all their corners.
     The fence is therefore always valid, and every point is at least *margin* inside. The
     user then drags, inserts or deletes corners, e.g. to cut away land.
- **Checks** (`route/checks.ts`, geometry only, no land / water check):
  - Start and end are set and there is at least one waypoint.
  - The fence has ≥ 3 corners and its edges do not cross.
  - Every point is inside the fence, and every leg stays inside it.
  - No two consecutive points are the same.

  **Export and upload stay disabled until every check passes**, with the failures listed in
  plain words. A draft can always be saved.
- Editing details:
  - A map click adds a point only while a tool is on (keys S / E / R / A / G; Esc turns it
    off), so panning never adds points.
  - A right-click menu, undo / redo (Ctrl+Z / Ctrl+Y) and a waypoint table with editable
    lat / lon, distance and bearing.
  - Typed coordinates are understood in several formats, including degrees / minutes /
    seconds.
  - Place search goes through the backend to Nominatim, only on Enter (per its usage
    policy).
  - A smooth trackpad / wheel zoom replaces Leaflet's, which jumped two levels per pinch.
  - The plan is kept in localStorage, so a reload loses nothing.
  - Save writes GeoJSON to the routes folder; export to GeoJSON or GPX.
- **Upload** shows its progress. **Arm** is one click.

**Live view** (switches automatically when the boat reports ARMED):
- Boat state, a compass, the route that is really on the boat, the boat icon with heading,
  the track, progress (next target), and the newest messages.
- **START…** opens the only dialog. It shows the route name, waypoints, distance, geofence
  and what happens at the end. Cancel has the focus. The dialog closes itself if the boat
  can no longer start, and it never covers the top bar.
- **DISARM** is one click.
- After the mission a banner shows how it ended.
- With the simulator: time-factor buttons (×1 … ×50) and GPS / SD on-off switches.

### C6.3 Telemetry page

- Instrument tiles: arm state, mode, next target, speed, heading, battery, position, GPS,
  samples, SD card, clock, and the latest sample (number, what the boat says, signal). Each value keeps the last thing the boat sent and is greyed with its
  age when no data comes.
- An out-of-range banner and link details (connected since, message counts, session state).
- **Notes** and the **sample label** (what is in the chamber), both written to the log.
- The session log as a table with filters by kind. It follows new lines unless the user
  scrolled up.

### C6.4 Sensor page (calibration and diagnosis)

Modelled on the bench console of the sensor rig:
- **Commands:**
  - LED test (blue / amber / off, with power) and a single reading.
  - Test run, which shows each of the boat's confirmation runs.
  - Calibration with a progress bar, and Stop.
  - Gain and test LED power.

  The boat refuses these while armed or busy, and refusals are shown inline.
- **Channel chart:** one bar per AS7341 channel (F1–F8, Clear, NIR) of the newest reading,
  in raw counts, coloured by wavelength. Saturation is the boat's flag (outline + "SAT") and
  is never worked out in the app. A table view gives the exact counts.
- **Chart scale (the "zoom", added 14 Dec 2026):**
  - The problem: small readings (e.g. a dark phase, or low gain) were invisible against an
    18 000-count full scale. The bench console had a top-of-scale choice for the same reason
    (fs, fs/2, fs/4, fs/8).
  - A selector sets the top of the chart to full scale, 1/2, 1/4, 1/8, 1/16, 1/64 or 1/256 of
    it, or "Fit largest bar" (rounded up to 1, 2 or 5 × 10ⁿ counts). A **Log** checkbox
    switches to a logarithmic scale.
  - The axis is labelled in counts at 0, ¼, ½, ¾ and the top.
  - Bars above the top are clipped and get an arrow. The tooltip says "above the top of the
    chart scale" and still gives the true count and % of full scale.
  - The choice is remembered in the browser.
  - It is **display only** (an allowed scaling). The counts, the table and the boat's
    saturation flag never change. The maths sits in `pages/sensor/scale.ts` with unit tests.
- **The boat's answer** per run and per test as a badge: a coloured dot + the word, never
  colour alone. Red = cyano, green = other algae, blue = clear, yellow = uncertain. The badge
  also shows the reason and the signal against its threshold.
- **Calibration grid:** 11 gains × 10 LED powers per LED, coloured by the boat's status
  letter, with the current settings outlined. Per-point details (threshold, blank, noise)
  are available.

### C6.5 Runs page (after the mission)

- The stored runs, and the boat's own list ("Check"; asked only when the page opens or on
  the button, never on a reconnect).
- **Download** with progress and **resume**. The completeness state is COMPLETE, or
  INCOMPLETE with the reason (pieces missing, checksum, no `run_close`, …). An incomplete run
  can still be reviewed up to the first gap.
- **SD card import** (the file from the card in a card reader): the fallback when the radio
  download fails, and the complete record anyway.
- **Run map:** the boat's route, geofence and track. Every sample is a dot at the position
  the boat sent, coloured by the boat's answer, with a tooltip of its values.
- **Heat map (stretch goal, M12, a demonstration):**
  - A smooth surface of the boat's cyanobacteria signal `cyano / cyano_min`, where 1 is the
    boat's own threshold. It uses **simple kriging**: a Gaussian covariance with about 45 m
    reach and a small nugget for smoothing.
  - Far from samples it settles at the run's lower quartile (capped at the threshold), so
    only places with signal stand out.
  - Colours run along the Turbo scale: blue (none), then green / yellow around the threshold,
    then red at 2× and more. It is drawn at 55 % opacity under the dots. Above 400 samples,
    the samples are first averaged into small squares.
  - It is **labelled "visualisation, not measured"** on the map. Its limits (the 45 m reach is
    a guess, it ignores currents and time, few samples give a rough picture) are stated
    behind a "?" button. **Only the dots are measurements.**
- **Exports:** GeoJSON, GPX, telemetry CSV, samples CSV. "Open folder" (desktop only).

### C6.6 Top bar, status bar, look and feel

- **Top bar:** the app name, the page tabs, boat state chips (link, arm state, mode) and the
  **E-STOP** button, outside the pages so it is on every page. The badge says "SIMULATED
  BOAT" with the simulator and "SIMULATED BOAT · ONLINE DEMO" in the online demo.
- **Status bar:** link, route on the boat, message counts, log file name, protocol, clock.
  With the simulator it has a button to take the boat out of range.
- **UI concept v3** (`docs/ui-concept/`, HTML mock-ups made first, 4 Dec):
  - Dark ground-station look (big map, instrument panel with large coloured numbers) with
    a classic-Windows edge (square corners, bevels, caption bars, status bar).
  - Yellow means ARMED / Arm; purple `#9C00FF` marks selection, the active page and the
    track.
  - Little text on screen: explanations sit behind "?" tips.
  - Resizable side columns, kept in the browser.
  - **The Start confirmation is the only dialog in the app.**

## C7. Boat-side firmware: BoatLink (`firmware/`)

### C7.1 Structure (built like BacteriaSensor)

- **One header, `BoatLink.h`:** settings at the top (Bluetooth name `Sentinel`, the key, SD
  card pins and clock, debug output), then every function with a comment.
- Basic use is `boatlink_begin()` in `setup()` and `boatlink_update()` in every `loop()`. The
  navigation code calls:
  - `boatlink_set_position(lat, lon, fix)`, `boatlink_set_gps_time`,
    `boatlink_set_motion`, `boatlink_set_battery`;
  - `boatlink_may_drive()` (motors only while true);
  - `boatlink_route()`, `boatlink_target()`, `boatlink_set_target()`;
  - `boatlink_mission_done()`, `boatlink_stop("why")`;
  - `boatlink_take_sample()` / `boatlink_sample_done(&result)`, `boatlink_note("text")`.
- `src/internal/` (plain C, no board calls):
  - `BoatLink.c`: lines in / out, session and key, commands, modes, telemetry, time.
  - `bl_route.c`: route upload, checks, flash storage, geofence.
  - `bl_runs.c`: SD card run files, index, list, downloads.
  - `bl_sensor.c`: passes BacteriaSensor's structs on as messages and runs the Sensor-page
    commands.
  - `bl_json.c`: just enough JSON. The reader finds top-level keys in place, with no
    copying or allocation; the writer builds one line in a fixed buffer and marks it bad
    instead of cutting it.
  - `bl_crypto.c`: CRC-32 and HMAC-SHA256.
- **`bl_hw.h` / `bl_hw_arduino.cpp`:** the only file with board calls: Bluetooth (the ESP32
  Arduino core's own `BLEStream` NUS on NimBLE, no extra library), time, LittleFS flash, the
  `SD` library. The PC tests replace it with a fake board.
- **Design / decision:**
  - One app at a time. A second connection is ignored, and advertising stops while an app
    is connected.
  - The E-stop is acted on inside the Bluetooth receive handler.
  - The SD card is checked every 2 s, and tried again every 5 s while not on a mission.
  - The route and the run counter are kept in flash.
  - The SD library is the ESP32 core's (it comes with the board support and sits on the
    well-tested ESP-IDF FAT). SdFat (extra dependency, changing API) and SD_MMC (needs 4-bit
    wiring) were not chosen.

### C7.2 Bench sketch and wiring (ESP32-S3-DevKitC clone, N16R8)

`firmware/src/main.cpp` stands in for the navigation code on the bench:
- No motors and no real GPS.
- **Three buttons:** GPIO 6 = take a sample, GPIO 7 = "target reached" (next waypoint, or
  mission done at the end), GPIO 15 = the boat's own stop switch.
- **A serial console:**
  - `g`: a fake GPS fix at the route's start, moved to each target reached.
  - `o`: put the position outside the fence (tests the geofence stop).
  - `s`, `n`, `x`, `m`, `?`: sample, next target, stop switch, note, status.
- It uses the real BacteriaSensor and a real SD card.

| Function | ESP32-S3 dev board | Arduino Nano ESP32 (final) |
|---|---|---|
| AS7341 I2C | SDA GPIO8, SCL GPIO9 | A4 / A5 |
| LED banks (HIGH = on) | blue GPIO4, amber GPIO5 (LED supply from the 5 V pin) | D5 / D6 |
| SD card (SPI, 3.3 V) | CS 39, MOSI 40, CLK 41, MISO 42 | D10, D11, D13, D12 |
| Buttons | 6, 7, 15 to GND | – (navigation code) |

GPIO 35–37 are used by the board's octal PSRAM. Builds: `pio run` (dev board: RAM 19.3 %,
flash 12.3 %) and `pio run -e nano_esp32`.

### C7.3 Tests

`pio test -e native` runs **35 Unity tests** of the real library on the PC with a fake board.
They cover:
- JSON reading and writing, CRC and HMAC test values;
- the session and key, ids and remembered acks;
- every mode transition and refusal, E-stop when locked;
- route upload and checks (including a half upload);
- run files, the index, downloads and resume;
- the sensor commands.

## C8. Desktop executable (`desktop/`)

- `build.py` builds the frontend (`npm run build`), then runs PyInstaller with
  `BoatCompanion.spec`. The result is one file, `BoatCompanion.exe` (about 17 MB), holding
  Python, the backend, its packages and the built frontend.
- `launcher.py` starts the simulated boat by default ("never the real boat by surprise").
  `BoatCompanion.exe --ble` talks to the real boat, and other options are passed through. A
  console window shows the address, data folder and log file, and closing it stops the app.
  Started a second time, it opens the running app instead.
- The exe is not signed, so Windows SmartScreen may warn on the first start.
- Usage note learned on 7 Dec: in PowerShell the exe needs `.\BoatCompanion.exe --ble` (no
  space in `--ble`, and `.\` because PowerShell does not run programs from the current folder
  by name).

## C9. Online demo (`server/`, M13, 14 Dec 2026)

**Need:** the teacher should be able to try the app without the boat or an installation.

**Design / decision:**
- **The same code, started with `--demo`.** It uses the simulated boat only, listens on all
  interfaces with the port from `$PORT`, and accepts its own site's pages (same-site Origin
  check). There is no "Open folder", SD imports are limited to 5 MB, and the top bar says
  ONLINE DEMO.
- There is no separate copy of the app, so the demo can never drift from the real one, and
  it **can never reach hardware**: `--demo` refuses `--ble`.

**Hosting choice (researched 14 Dec 2026):**

| Option | Free plan | Verdict |
|---|---|---|
| **Render** (Docker web service) | 750 h/month; sleeps after 15 min without traffic, ~1 min to wake; 512 MB RAM, 0.1 CPU; disk wiped on every restart | **Chosen:** free, runs a Docker image from GitHub, supports WebSockets |
| Hugging Face Spaces (Docker) | Docker Spaces now need a paid plan | Not free for this |
| Koyeb | Free instance, sleeps after 1 h idle | Possible alternative |

Sources consulted: codecapsules.io (Render alternatives), render.com/hosting/docker,
agentdeals.dev/vendor/render, huggingface.co docs (manage Spaces), koyeb.com docs
(scale-to-zero). The free-tier details change often and should be re-checked before they are
quoted.

**How it is built:**
- `server/Dockerfile` has two stages. The first is Node 26: `npm ci` + `npm run build`. The
  second is Python 3.13-slim: it installs only fastapi, uvicorn, python-multipart and
  platformdirs (no Bluetooth, no PyInstaller), runs as a non-root user and starts
  `python -m app --demo --data-dir /data`.
- `render.yaml` (in the repository root) describes the web service: free plan, Docker, health
  check `/api/status`, no automatic deploys.
- The user deploys it: push to GitHub, create the service from the Blueprint, then "Manual
  Deploy" for updates.

**Honest limits:**
- One shared simulated boat and no login: everyone with the link drives the same boat.
- Data is lost on restart.
- It sleeps when idle.
- The Docker image was not built locally (Docker is not installed on the development PC).
  The demo mode itself was tested locally.

## C10. Data files

```
Documents\BoatCompanion\            (--data-dir overrides; tests use a temporary folder)
  routes\<name>.geojson             FeatureCollection: start, waypoints (LineString), end, geofence, optional area
  runs\<run id>\run.jsonl           the boat's run file (JSON Lines, same shapes as the live link)
               meta.json            source (download / SD), state, length, CRC, why incomplete
               partial.json         pieces of an unfinished download (resume)
               exports …            GeoJSON, GPX, telemetry CSV, samples CSV
  logs\log_YYMMDD_hhmmss.txt        one session log per backend start
```

**Design / decision (JSON Lines for runs):**
- There is one parser for live telemetry, downloads and SD imports, and the session log holds
  the same lines.
- A run mixes record types (positions, events, sensor runs with nested arrays), which would
  need a very wide CSV.
- New fields do not break old files, and one damaged line is skipped without losing the rest.
- The cost is a file about 2–3× larger than CSV: a 30-minute run is a few hundred kB.
- CSV stays the export format, for spreadsheets.

## C11. Testing and verification

| Suite | Count (14 Dec 2026) | What it covers |
|---|---|---|
| Backend, pytest (simulator only, never hardware) | **265 tests**, all pass | Protocol encode / decode, limits, key, CRC, chunking; session log; hub (forwarding, ids, session setup, reconnect sends nothing, sensor cache); E-stop re-send, unreachable, confirmed; route upload incl. lost acks and refusals; run download, resume, CRC mismatch, **lost-bytes pieces**, SD import, completeness; simulated boat (every rule and refusal, driving, geofence, end of mission, link loss); simulated sensor; BLE link with a fake client; web server incl. Origin rule and demo mode |
| Frontend, Vitest (+ jsdom) | **139 tests**, all pass; type check clean | Store reducer, sensor reducer, stale timers, **UI safety rules**, route model, checks, auto fence, cover area, coordinate parsing, GeoJSON / GPX, editor undo / redo, wheel zoom, log view, heat map maths, Runs page model, **chart scale** |
| BoatLink, Unity on the PC | **35 tests** | Section C7.3 |
| BacteriaSensor (rig), Unity on the PC | **91 tests** | Part B section 8.5 |
| Manual | – | Every feature in Firefox / Zen first, then Chrome / Edge; screenshots of the pages with headless Chrome against the simulator |
| Hardware | 7 and 8 Dec 2026 | Part D. The user tested; the AI assistant never had access to the hardware |

## C12. Development history of the app (versioning)

### C12.1 Commits

| Commit | Date (local) | Message | Size | Content |
|---|---|---|---|---|
| d6ebf26 | 4 Dec 17:45 | initial commit | 15 files, +487 | Project rules (`CLAUDE.md`), plan, project background |
| 45b197e | 4 Dec 21:14 | initial development. steps 1 through 4 | 99 files, +10 315 | M0–M4: UI concept v3 mock-ups; backend skeleton, session log, hub, WebSocket, simulator (states, rules, route, driving, geofence); E-stop re-send; frontend shell, top bar with E-STOP, Mission page with checklist, checks, auto geofence |
| c039c97 | 5 Dec 01:59 | interface development. map and routing | 47 files, +1 663 / −403 | Map editing refinements: tools, right-click menu, undo / redo, waypoint table, cover area, coordinates, place search, wheel zoom |
| b1f28a3 | 5 Dec 14:55 | Telemetry and Sensor pages added | 37 files, +2 530 | M5 Telemetry, M6 Sensor page + simulated sensor (bench-protocol shapes then) |
| 13f80c4 | 5 Dec 16:41 | Run page and bacteria heatmap v0 added | 34 files, +2 364 | M7 Runs page (download, completeness, SD import, exports), simulated SD card, heat map v0 |
| 5957209 | 6 Dec 16:56 | heatmap improved and protocol made | 66 files, +2 918 / −1 375 | **Protocol v1** written and implemented (M9: key, time, arm without fix, `no_sd`, library-struct sensor messages, no route limits), `temp-1` removed; M8 desktop executable; heat map changed to kriging |
| 094653c | 7 Dec 23:10 | Bluetooth connection implemented | 56 files, +9 253 | M10 BoatLink library + bench sketch + unit tests (33 then; 34 with the boat settings of 15 Dec, 35 with the motor test of 16 Dec); M11 `BleLink` (bleak); copy of BacteriaSensor; **the run-download fix (`writeTo`)** |
| (uncommitted) | 7–14 Dec | – | 17 files changed + new | Stricter download checks (piece length), sensor chart scale, online demo (`--demo`, Docker, Render), demo badge, doc updates, this document |

### C12.2 Milestones

| # | Milestone | Status |
|---|---|---|
| M0 | Workspace, tools, dependencies | done 4 Dec |
| M1 | Backend skeleton: `--sim`, data folder, session log, hub, WebSocket, link interface, minimal simulated boat | done 4 Dec |
| M2 | Simulator: states, rules, refusals, route upload, driving, end of mission, geofence, link loss; E-stop re-send and route upload in the backend | done 4 Dec |
| M3 | Frontend shell: pages, connection status, E-STOP states, stale marking | done 4 Dec |
| M4 | Mission page: map, checklist, checks, save / load / export, upload, Plan / Live views, Arm, Start confirmation, Disarm, track | done 4–5 Dec |
| M5 | Telemetry page | done 5 Dec |
| M6 | Sensor page + simulated sensor | done 5 Dec |
| M7 | Runs page | done 5 Dec |
| M8 | Desktop executable | done 6 Dec |
| M9 | Protocol v1 in backend, frontend and simulator | done 6 Dec |
| M10 | BoatLink library + bench sketch, PC unit tests | done 7 Dec; hardware-tested by the user 7 Dec |
| M11 | Bluetooth link in the backend (`--ble`) | done 7 Dec; hardware-tested by the user 7 Dec |
| M12 | Stretch: bacteria map overlay (dots + heat map) | done as a demonstration (simulated data only) |
| M13 | Online demo and sensor chart scale | done 14 Dec; the deployment is left to the user |

### C12.3 Decision log (app)

| Date | Decision | Reason |
|---|---|---|
| 3 Dec | Local web app + Python backend; Bluetooth in the backend | Firefox / Zen has no Web Bluetooth; UI works in any browser |
| 3 Dec | Safety model: boots disarmed, arm / start by the app, E-stop on every page, link loss does not stop an armed boat | The boat is autonomous and out of range most of the time |
| 4 Dec | Route = start + waypoints + end + geofence; checklist; export / upload only when all checks pass | The boat must never get an invalid route |
| 4 Dec | Geofence auto-generated with a margin, then edited | Always valid to start with; the user removes land |
| 4 Dec | JSON Lines for run data; CSV only as export | One parser; mixed record types; robust to damage |
| 4 Dec | Data in `Documents\BoatCompanion\` | The user's work should be where they look and backups reach |
| 4 Dec | TypeScript + Vitest; no UI framework | Same pipeline as Vite; readable code for students |
| 4 Dec | UI concept v3: dark ground station, classic-Windows edge, one dialog only | Readability outdoors on a laptop, no pop-ups hiding E-STOP |
| 5 Dec | Heat map as a labelled visualisation only | The app must not present interpolation as measurement |
| 6 Dec | Protocol v1: NUS + JSON lines, shared key, ids + idempotent acks, safety rules in BoatLink, SD card required, no route size limit | Section C3 |
| 7 Dec | No wired link: Bluetooth LE from the start | The ESP32-S3 board arrived early |
| 14 Dec | Online demo on Render (Docker), same code with `--demo` | Free; no drift between demo and app |
| 14 Dec | Sensor chart scale (fs … fs/256, fit, log) | Small readings were unreadable; same idea as the bench console |

### C12.4 Problems found and lessons

- **The run download over BLE failed on hardware** (7 Dec): the ESP32 core's `BLEStream::write()`
  reports lost notifications as sent. Found from the session log, fixed in BoatLink the same
  evening, and the app's checks were made stricter. Full story in Part D.
- **Windows caches GATT tables:** a re-flashed board could be misread, so the app asks for a
  fresh table on every connect.
- **Opening the dev board's serial monitor resets it** (DTR / RTS), so it reboots disarmed.
  This is harmless, and the app never opens a COM port.
- **The dev board's debug output** is on the USB port marked COM / UART, not the native USB
  port.
- **Leaflet's wheel zoom** jumped two levels per trackpad pinch and was replaced.
- **Any web page can reach localhost.** This was found as a design risk and fixed with the
  Origin check before any hardware existed.
- The simulated boat's first telemetry goes out before the link is up and is lost, as over a
  real radio. This was kept on purpose.

## C13. Technology and versions

| Part | Choice |
|---|---|
| Backend | Python 3.13 on the development PC (3.11+ supported); FastAPI 0.165, uvicorn 0.55, python-multipart, platformdirs |
| Bluetooth | bleak 3.1 |
| Backend tests | pytest 9.2, pytest-asyncio, httpx2 (FastAPI's TestClient) |
| Frontend | TypeScript 7 (strict), Vite 8, Leaflet 1.9, fonts from `@fontsource` (bundled; no CDN at run time) |
| Frontend tests | Vitest 5 + jsdom |
| Packaging | PyInstaller 6.22 (one-file exe) |
| Firmware | PlatformIO, Arduino framework (ESP32 Arduino core), Unity tests on the PC (`native`) |
| Boards | Bench: ESP32-S3-DevKitC-1 clone, N16R8 (16 MB flash, 8 MB PSRAM). Final: Arduino Nano ESP32 (ESP32-S3). Sensor rig: Wemos D1 mini (ESP8266) |
| Online demo | Docker (Node 26 build stage, Python 3.13-slim), Render free plan |

All dependencies are pinned (`requirements.txt`, `package-lock.json`).

---

# Part D. Hardware tests of the app ↔ boat link (7–8 Dec 2026)

## D1. Setup

- **Boat stand-in:** the ESP32-S3-DevKitC clone with BoatLink and the bench sketch
  (firmware `boatlink-1.0`, board `esp32s3_devkitc`, name `Sentinel`). It had a real SD card
  module and the bacteria sensor attached (AS7341 + LED banks), and was powered by USB.
- **No motors, no GPS:** the fake GPS and the buttons of section C7.2.
- **PC:** the companion app with `--ble`. The laptop's own Bluetooth adapter was used, with no
  pairing.
- The user ran the tests; the AI assistant analysed the session logs afterwards.
- **The sensor on this board was not calibrated yet**, so every sensor test correctly
  answered `uncertain / not_calibrated`. The detection itself was tested on the bench rig
  (Part B), not here.

## D2. Results (measured, from the session logs)

| What | Result |
|---|---|
| Connect without pairing | Found by name and connected within ~3–5 s of the backend start; session (`hello` → `auth` → `time`) ready ~0.25–0.3 s after connecting |
| Telemetry period | Median gap **0.48 s** between `tel` lines (5 414 lines in the longest session). Specified: 0.5 s |
| Command → `ack` time (PC side) | Typically **80–120 ms** (e.g. `route_chunk` median 120 ms, `s_led` 102 ms, `arm` 89 ms); `start` 175–228 ms (it opens the run file on the SD card) |
| **E-stop** | Pressed 21:39:57.983, **confirmed by the boat 21:39:58.102 (119 ms)**, event `estop` |
| Route upload | 44 waypoints + 23 geofence corners = **10 chunks in 1.40 s**; repeated in the second session in 1.69 s; event `route_stored` both times |
| Arm without a fix | `arm` refused `no_fix` (indoors), then armed with "Arm without GPS fix": event `armed` with text "no GPS fix". Exactly protocol section 5.3 |
| Mission | `start` → event `started` with the run id; the "target reached" button → `mission_done` (disarmed by the boat) |
| Sensor commands | 23 LED tests, 4 single readings, 4 test runs, 1 gain / power change, all acknowledged; 40 + 12 readings shown in the chart; 9 + 3 samples, all `uncertain / not_calibrated` (correct: no calibration on the board) |
| Link loss | Two link losses in the long session (21:30:29 and 21:39:04), automatically reconnected after **5.1 s and 5.8 s**, session ready again ~0.3 s later. No command was sent on reconnect (as required). The cause was not recorded (board reset or out of range) |
| Run download, before the fix | **Failed** (session `log_261207_215841`): see D3 |
| Run download, after the fix | Session `log_261207_230722`: **58 chunks, complete in 0.98 s** (about 17 kB/s), length and CRC matched |
| SD card import | The SD card file of the failed run (21 340 bytes, 109 lines) imported as COMPLETE; its length and CRC-32 matched the boat's own index (`b0fb6a53`), so the card was intact |

## D3. The run-download failure: symptoms, analysis, cause, fix

**Symptom (reported by the user):** "The Bluetooth import was constantly failing. Every time I
resumed it would go further until a point and then reset to 0 again. It never completed." The
SD card import of the same run worked.

**Evidence (session log `log_261207_215841.txt`):**
- The run had 72 pieces. Each attempt received some pieces, and the backend logged
  `unusable line from the boat (too_long)` or `(bad_json)` a few times per attempt. Then it
  waited 5 s without data and reported "incomplete (chunks missing)".
- Each resume started at the first missing piece (11, 20, 29, 40, 55, 64), so it "went
  further".
- At the end all 72 pieces were "there", but the CRC-32 of the joined file did not match.
  The app then correctly threw the pieces away ("checksum did not match: download it again")
  and started from 0. That is the "reset to 0".
- The SD file was intact (length and CRC matched the boat's index). So the bytes were lost
  **on the way**, not on the card.

**Analysis:**
- `too_long` and `bad_json` mean that two lines had run into each other, i.e. bytes in the
  middle (including a `\n`) were missing. A piece that kept valid JSON but lost bytes inside
  its string passed as a piece but spoiled the CRC.
- Bytes were therefore being dropped by the boat's Bluetooth sending during the burst. Live
  telemetry, a few lines per second, never showed it.

**Root cause (found in the ESP32 Arduino core 4.x source):**
- BoatLink sent with `BLEStream::write()`, which notifies every subscriber through
  `sendToSubscribers`.
- When NimBLE has no free buffer for a notification (`ble_hs_mbuf_from_flat` fails), that
  path still reported the bytes as sent. The library therefore dropped them silently and
  carried on with the next ones.
- `BLEStream::writeTo(peer, …)` (`sendToConnection`) returns the real status.

**Fix (firmware, 7 Dec 22:54):** `bl_hw_link_write()` now sends with `writeTo()` to its one
connected app. When the stack is out of buffers, the rest of the line stays queued and is
sent on the next loop:

```cpp
/* writeTo, not write: write() counts a notification the stack had no buffer for as
 * sent (lost bytes). writeTo stops there, so the rest stays queued for the next loop. */
for (const BLEConnInfo &peer : ble.peers()) {
    if (peer.getHandle() == handle) return ble.writeTo(peer, (const uint8_t *)data, len);
}
```

**Defence in depth (app, 14 Dec):** every piece but the last must be exactly 300 bytes, and
the last 1–300. A piece of another length lost bytes: it is dropped and asked for again. A
wrong total length drops only the last piece. Only a CRC mismatch with full-length pieces
starts over. Pieces loaded from an old `partial.json` are filtered the same way. Two new
pytest tests spoil pieces on purpose.

**Verification:** after flashing the fixed firmware, the next session (`log_261207_230722`,
23:07 local) downloaded a new run of 58 pieces **complete in 0.98 s**, with no warnings.
**Limit:** that was one download of one short run. Longer runs, the Nano ESP32 and real
distances were not tested.

## D4. What has not been tested on hardware

- The real boat (motors, real GPS, the navigation code by the teammates), the Arduino Nano
  ESP32, the custom PCB.
- Bluetooth range outdoors and behaviour at the edge of range. Range was never a goal.
- A calibrated sensor on the ESP32-S3 board, i.e. a real detection through the app.
- Long runs (30 minutes or more) downloaded over BLE.
- The desktop executable with `--ble` was built and used, but not on several PCs.
- The online demo on Render (deployment is left to the user).

## D5. Generated data of the hardware sessions

Times in this section are UTC (the session logs use UTC; local time = UTC + 1 h). Sessions
with 0 lines are backend starts while the board was off or out of range.

### Real-board sessions (ESP32-S3 dev board over Bluetooth LE)

| Log | Time (UTC) | Firmware | Board | Lines from boat | Lines to boat | Connects | Link losses |
|---|---|---|---|---|---|---|---|
| log_261207_215538.txt | 2026-12-07T20:55 → 20:57 | boatlink-1.0 | esp32s3_devkitc | 227 | 3 | 1 | 0 |
| log_261207_215841.txt | 2026-12-07T20:58 → 21:44 | boatlink-1.0 | esp32s3_devkitc | 5819 | 84 | 3 | 2 |
| log_261207_224620.txt | 2026-12-07T21:46 → 21:48 | – | – | 0 | 0 | 0 | 0 |
| log_261207_230611.txt | 2026-12-07T22:06 → 22:06 | – | – | 0 | 0 | 0 | 0 |
| log_261207_230722.txt | 2026-12-07T22:07 → 22:09 | boatlink-1.0 | esp32s3_devkitc | 345 | 24 | 1 | 0 |
| log_261208_101657.txt | 2026-12-08T09:16 → 09:17 | – | – | 0 | 0 | 0 | 0 |
| log_261208_101935.txt | 2026-12-08T09:19 → 09:19 | – | – | 0 | 0 | 0 | 0 |

#### `log_261207_215538.txt`

- link: ble (Bluetooth boat 'Sentinel')
- Lines from the boat: 227 (`tel` 221, `ack` 3, `hello` 1, `sensor` 1, `cal` 1); lines to the boat: 3 (`hello` 1, `auth` 1, `time` 1).
- Telemetry: 221 lines, median gap 0.480 s, 0 gaps over 1.5 s (longest 0.5 s).
- Command → `ack` time on the PC (ms): `auth` median 6 (n=1, max 6); `hello` median 121 (n=1, max 121); `time` median 113 (n=1, max 113).

Log events (INFO / WARN / NOTE), as written:

| PC time (UTC) | Kind | Text |
|---|---|---|
| 20:55:38.425 | INFO | backend started, link ble: Bluetooth boat 'Sentinel' |
| 20:55:42.109 | INFO | connected: Bluetooth boat 'Sentinel' (14:C1:9F:C8:D2:95) |
| 20:55:42.349 | INFO | session: ready |

#### `log_261207_215841.txt`

- link: ble (Bluetooth boat 'Sentinel')
- Lines from the boat: 5819 (`tel` 5414, `run_chunk` 173, `ack` 84, `sensor` 76, `reading` 40, `srun` 9, `sample` 9, `event` 5, `hello` 3, `cal` 3, `run_end` 2, `runs` 1); lines to the boat: 84 (`s_led` 23, `run_get` 14, `run_stop` 12, `route_chunk` 10, `s_read` 4, `s_test` 4, `hello` 3, `auth` 3, `time` 3, `arm` 2, `s_set` 1, `estop` 1, `route_begin` 1, `route_end` 1, `start` 1, `runs` 1).
- Telemetry: 5414 lines, median gap 0.480 s, 2 gaps over 1.5 s (longest 15.9 s).
- Command → `ack` time on the PC (ms): `arm` median 89 (n=2, max 105); `auth` median 5 (n=3, max 58); `estop` median 118 (n=1, max 118); `hello` median 120 (n=3, max 121); `route_begin` median 82 (n=1, max 82); `route_chunk` median 120 (n=10, max 121); `route_end` median 120 (n=1, max 120); `run_get` median 120 (n=14, max 178); `run_stop` median 82 (n=12, max 123); `runs` median 68 (n=1, max 68); `s_led` median 102 (n=23, max 178); `s_read` median 105 (n=4, max 118); `s_set` median 91 (n=1, max 91); `s_test` median 84 (n=4, max 84); `start` median 228 (n=1, max 228); `time` median 113 (n=3, max 120).
- Refusals: `arm` → `no_fix` ×1.
- Boat events: 21:39:58 `estop`, 21:40:21 `route_stored` (r8cd02dcc), 21:40:29 `armed` (no GPS fix), 21:40:46 `started` (r261207_214046), 21:41:33 `mission_done`.
- Sensor tests (`sample`): 9, answers ('uncertain', 'not_calibrated') 9 (the sensor was not calibrated on this board yet).

Log events (INFO / WARN / NOTE), as written:

| PC time (UTC) | Kind | Text |
|---|---|---|
| 20:58:41.737 | INFO | backend started, link ble: Bluetooth boat 'Sentinel' |
| 20:58:44.813 | INFO | connected: Bluetooth boat 'Sentinel' (14:C1:9F:C8:D2:95) |
| 20:58:45.053 | INFO | session: ready |
| 21:30:29.358 | INFO | disconnected: Bluetooth link lost (out of range or boat off) |
| 21:30:34.456 | INFO | connected: Bluetooth boat 'Sentinel' (14:C1:9F:C8:D2:95) |
| 21:30:34.756 | INFO | session: ready |
| 21:39:04.473 | INFO | disconnected: Bluetooth link lost (out of range or boat off) |
| 21:39:10.280 | INFO | connected: Bluetooth boat 'Sentinel' (14:C1:9F:C8:D2:95) |
| 21:39:10.520 | INFO | session: ready |
| 21:39:57.983 | INFO | E-STOP pressed (id 42) |
| 21:39:58.102 | INFO | E-STOP confirmed by the boat (id 42) |
| 21:40:19.859 | INFO | route upload r8cd02dcc: 44 waypoints, 23 geofence corners, 10 chunks |
| 21:40:21.262 | INFO | route upload r8cd02dcc: ok |
| 21:41:45.480 | INFO | run download r261207_214046: from chunk 0 |
| 21:41:45.606 | WARN | unusable line from the boat (too_long) |
| 21:41:45.626 | WARN | unusable line from the boat (bad_json) |
| 21:41:45.982 | WARN | unusable line from the boat (too_long) |
| 21:41:50.726 | INFO | run download r261207_214046: incomplete (chunks missing) |
| 21:41:55.540 | INFO | run download r261207_214046: from chunk 11 of 72 |
| 21:41:55.833 | WARN | unusable line from the boat (bad_json) |
| 21:41:56.003 | WARN | unusable line from the boat (bad_json) |
| 21:42:00.926 | INFO | run download r261207_214046: incomplete (chunks missing) |
| 21:42:04.707 | INFO | run download r261207_214046: from chunk 20 of 72 |
| 21:42:04.946 | WARN | unusable line from the boat (too_long) |
| 21:42:05.012 | WARN | unusable line from the boat (bad_json) |
| 21:42:05.020 | WARN | unusable line from the boat (bad_json) |
| 21:42:10.105 | INFO | run download r261207_214046: incomplete (chunks missing) |
| 21:42:11.839 | INFO | run download r261207_214046: from chunk 29 of 72 |
| 21:42:12.081 | WARN | unusable line from the boat (too_long) |
| 21:42:17.125 | INFO | run download r261207_214046: incomplete (chunks missing) |
| 21:42:18.504 | INFO | run download r261207_214046: from chunk 40 of 72 |
| 21:42:19.043 | WARN | unusable line from the boat (bad_json) |
| 21:42:23.965 | INFO | run download r261207_214046: incomplete (chunks missing) |
| 21:42:26.026 | INFO | run download r261207_214046: from chunk 55 of 72 |
| 21:42:26.483 | WARN | unusable line from the boat (bad_json) |
| 21:42:31.405 | INFO | run download r261207_214046: incomplete (chunks missing) |
| 21:42:33.434 | INFO | run download r261207_214046: from chunk 64 of 72 |
| 21:42:33.647 | INFO | run download r261207_214046: incomplete (checksum did not match: download it again) |
| 21:42:42.911 | INFO | run download r261207_214046: from chunk 0 of 72 |
| 21:42:43.523 | WARN | unusable line from the boat (bad_json) |
| 21:42:48.265 | INFO | run download r261207_214046: incomplete (chunks missing) |
| 21:42:51.879 | INFO | run download r261207_214046: from chunk 10 of 72 |
| 21:42:52.116 | WARN | unusable line from the boat (bad_json) |
| 21:42:52.523 | WARN | unusable line from the boat (bad_json) |
| 21:42:57.265 | INFO | run download r261207_214046: incomplete (chunks missing) |
| 21:42:58.959 | INFO | run download r261207_214046: from chunk 20 of 72 |
| 21:42:59.483 | WARN | unusable line from the boat (bad_json) |
| 21:43:04.346 | INFO | run download r261207_214046: incomplete (chunks missing) |
| 21:43:08.025 | INFO | run download r261207_214046: from chunk 30 of 72 |
| 21:43:08.380 | WARN | unusable line from the boat (bad_json) |
| 21:43:08.483 | WARN | unusable line from the boat (bad_json) |
| 21:43:13.466 | INFO | run download r261207_214046: incomplete (chunks missing) |
| 21:43:14.454 | INFO | run download r261207_214046: from chunk 40 of 72 |
| 21:43:14.629 | WARN | unusable line from the boat (bad_json) |
| 21:43:14.633 | WARN | unusable line from the boat (bad_json) |
| 21:43:15.023 | WARN | unusable line from the boat (bad_json) |
| 21:43:19.706 | INFO | run download r261207_214046: incomplete (chunks missing) |
| 21:43:20.170 | INFO | run download r261207_214046: from chunk 53 of 72 |
| 21:43:20.482 | WARN | unusable line from the boat (bad_json) |
| 21:43:25.466 | INFO | run download r261207_214046: incomplete (chunks missing) |
| 21:43:30.674 | INFO | run download r261207_214046: from chunk 62 of 72 |
| 21:43:30.833 | INFO | run download r261207_214046: incomplete (checksum did not match: download it again) |

#### `log_261207_224620.txt`

- link: ble (Bluetooth boat 'Sentinel')
- Lines from the boat: 0 (); lines to the boat: 0 ().

Log events (INFO / WARN / NOTE), as written:

| PC time (UTC) | Kind | Text |
|---|---|---|
| 21:46:20.152 | INFO | backend started, link ble: Bluetooth boat 'Sentinel' |
| 21:46:25.271 | WARN | link: connect failed: boat 'Sentinel' not found (switched on? in range?) |
| 21:46:38.748 | INFO | run imported from the SD card: r261207_214046 (r261207_214046.jsonl) |
| 21:48:03.835 | WARN | link: still cannot connect after 15 attempts: boat 'Sentinel' not found (switched on? in range?) |

#### `log_261207_230611.txt`

- link: ble (Bluetooth boat 'Sentinel')
- Lines from the boat: 0 (); lines to the boat: 0 ().

Log events (INFO / WARN / NOTE), as written:

| PC time (UTC) | Kind | Text |
|---|---|---|
| 22:06:11.381 | INFO | backend started, link ble: Bluetooth boat 'Sentinel' |

#### `log_261207_230722.txt`

- link: ble (Bluetooth boat 'Sentinel')
- Lines from the boat: 345 (`tel` 216, `run_chunk` 58, `ack` 24, `sensor` 20, `reading` 12, `event` 4, `srun` 3, `sample` 3, `runs` 2, `hello` 1, `cal` 1, `run_end` 1); lines to the boat: 24 (`route_chunk` 10, `s_led` 3, `arm` 2, `runs` 2, `hello` 1, `auth` 1, `time` 1, `route_begin` 1, `route_end` 1, `start` 1, `run_get` 1).
- Telemetry: 216 lines, median gap 0.480 s, 0 gaps over 1.5 s (longest 1.1 s).
- Command → `ack` time on the PC (ms): `arm` median 102 (n=2, max 119); `auth` median 58 (n=1, max 58); `hello` median 120 (n=1, max 120); `route_begin` median 131 (n=1, max 131); `route_chunk` median 120 (n=10, max 300); `route_end` median 119 (n=1, max 119); `run_get` median 90 (n=1, max 90); `runs` median 116 (n=2, max 166); `s_led` median 85 (n=3, max 146); `start` median 175 (n=1, max 175); `time` median 119 (n=1, max 119).
- Refusals: `arm` → `no_fix` ×1.
- Boat events: 22:07:52 `route_stored` (r8cd02dcc), 22:07:56 `armed` (no GPS fix), 22:08:04 `started` (r261207_220803), 22:08:38 `mission_done`.
- Sensor tests (`sample`): 3, answers ('uncertain', 'not_calibrated') 3 (the sensor was not calibrated on this board yet).

Log events (INFO / WARN / NOTE), as written:

| PC time (UTC) | Kind | Text |
|---|---|---|
| 22:07:22.432 | INFO | backend started, link ble: Bluetooth boat 'Sentinel' |
| 22:07:27.616 | WARN | link: connect failed: boat 'Sentinel' not found (switched on? in range?) |
| 22:07:39.880 | INFO | connected: Bluetooth boat 'Sentinel' (14:C1:9F:C8:D2:95) |
| 22:07:40.180 | INFO | session: ready |
| 22:07:50.489 | INFO | route upload r8cd02dcc: 44 waypoints, 23 geofence corners, 10 chunks |
| 22:07:52.180 | INFO | route upload r8cd02dcc: ok |
| 22:08:54.791 | INFO | run download r261207_220803: from chunk 0 |
| 22:08:55.768 | INFO | run download r261207_220803: complete |

#### `log_261208_101657.txt`

- link: ble (Bluetooth boat 'Sentinel')
- Lines from the boat: 0 (); lines to the boat: 0 ().

Log events (INFO / WARN / NOTE), as written:

| PC time (UTC) | Kind | Text |
|---|---|---|
| 09:16:58.015 | INFO | backend started, link ble: Bluetooth boat 'Sentinel' |
| 09:17:03.077 | WARN | link: connect failed: boat 'Sentinel' not found (switched on? in range?) |
| 09:17:07.990 | INFO | backend stopped |
| 09:17:07.990 | INFO | log closed |

#### `log_261208_101935.txt`

- link: ble (Bluetooth boat 'Sentinel')
- Lines from the boat: 0 (); lines to the boat: 0 ().

Log events (INFO / WARN / NOTE), as written:

| PC time (UTC) | Kind | Text |
|---|---|---|
| 09:19:35.332 | INFO | backend started, link ble: Bluetooth boat 'Sentinel' |

#### The run file from the SD card

`r261207_214046.jsonl`: 21340 bytes, 109 lines (`tel` 96, `run_wp` 3, `run_fence` 2, `event` 2, `srun` 2, `sample` 2, `run` 1, `run_close` 1). First line `run` (route `r8cd02dcc`, clock `app`, 44 waypoints, 23 fence corners, fw `boatlink-1.0`); last line `run_close` why `mission_done`, lines 108. Its length and CRC-32 matched the boat's own index entry (21340 bytes, `b0fb6a53`), so the file on the card was intact; only the radio download had lost bytes (fixed 7 Dec 2026, see section D3).


---

# Part E. Limitations and future work (app side)

The sensor's limits are in Part B section 10. The app's own limits, stated honestly:

1. **Proof of concept.** It has not been tested with the real boat (motors, GPS, navigation
   code), the Arduino Nano ESP32 or the custom PCB. The link was tested on a bench board
   indoors over short distances (Part D).
2. **Bluetooth range only.** Out of range the app cannot reach the boat, **including the
   E-stop**. Safety therefore relies on the boat: the geofence, the end of the mission and its
   own stop switch. Range was never a goal and was not measured.
3. **Security is light by design.** The shared key keeps out strangers with a phone app, not
   someone who has read the source. There is no encryption on the link (section C3.3). The
   online demo has no login: everyone shares one simulated boat.
4. **No offline maps.** Without internet the map background is missing. Route, boat, track and
   samples are still drawn.
5. **The heat map is a visualisation, not data.** Its parameters (45 m reach, background
   level) are guesses, and it was developed on simulated runs only. It knows nothing about
   currents, depth or time.
6. **Simulated data everywhere a real boat was missing.** The simulator's sensor answers,
   bloom patches, driving and refusal details are canned or guessed. **Nothing from the
   simulator is evidence about water quality or the boat.**
7. **The run download was verified once after the fix** (58 pieces). Long runs and
   downloads at the edge of range are untested. The SD card import is the fallback, and the
   card is the complete record anyway.
8. **The UI was tested mainly by its developer.** No usability test with other users was done.
9. **The online demo's Docker image was not built locally.** Free hosting sleeps after 15 idle
   minutes and loses its data on restart.

**Future work:** test with the real boat and the Nano ESP32; calibrate the sensor in the
boat's chamber (Part B section 12); measure the Bluetooth range and the download speed of a
30-minute run; BLE pairing with a passkey for a product; offline map tiles (only within the
OpenStreetMap tile policy); validate the heat map against real runs; a usability test with
someone who did not build it.

---

# Appendix A. Sensor bench data, session by session (generated from the raw logs)

Generated on 14 Dec 2026 by one script from the six bench session logs of the sensor rig
(`gui/logs/log_*.txt`). It complements Part B section 9, which holds the analysed and
re-evaluated results. Here are the raw facts per session:

- the timeline of connections, sample labels and the team's notes (verbatim);
- the calibration summaries with their status grids;
- per-label statistics of the firmware's own reported signals;
- every final answer of every test;
- mean spectra (`lit − dark`) per label.

How to read it:
- Times are the PC's local time (CET). "Label" is the sample label set in the console when the
  line was logged.
- A **run** is one dark–blue–dark–amber sequence (`detect` message). A **test** is one
  requested measurement (1 run, or up to 13 / 9 runs with the confirmation sweep). Its
  **final answer** is the last `detect` of the test.
- The reported signals changed with the bench protocol version:
  - protocol 4 (fw 0.5.0): `why_chl`, `why_pc` (net counts) and `why_ratio_pct`;
  - protocols 5–6 (fw 0.6.0–0.7.0): the ratio rises `chl_blue`, `chl_amber`, `pc_amber` (in %),
    light back (`refl_*`) and, in 6, movement (`move_*`).

  Part B section 9.3 recomputed all sessions with the final rule. Its numbers and these can
  differ where older firmware reported other quantities.
- Labels were set by hand and are sometimes late or early by a few tests. Part B's segments
  were made from the labels **and** the notes, so they are more accurate than the raw label
  column here.

## Overview of the bench sessions

| Log | Time | Firmware | Proto | Runs decided (`detect`) | Tests (final answers) | Final answers | Messages |
|---|---|---|---|---|---|---|---|
| log_261125_213833.txt | 2026-11-25 21:38 → 21:39 | – |  | 0 | 0 | – |  |
| log_261125_232725.txt | 2026-11-25 23:27 → 00:29 | 0.5.0 | 4 | 189 | 37 | clear 25, uncertain 10, cyano 2 | reading 3191, state 3128, calpt 1540, test 739, detect 189, cal 12, hello 5 |
| log_261126_133419.txt | 2026-11-26 13:34 → 14:44 | 0.6.0 | 5 | 345 | 57 | cyano 26, clear 19, uncertain 10, algae 2 | state 3666, reading 3584, calpt 1540, test 895, detect 345, cal 13, hello 6 |
| log_261126_220820.txt | 2026-11-26 22:08 → 22:58 | 0.6.0 | 5 | 334 | 182 | clear 163, algae 19 | calpt 1540, state 1410, reading 1337, test 334, detect 334, cal 14, hello 7 |
| log_261126_233237.txt | 2026-11-26 23:32 → 00:08 | 0.6.0 | 5 | 648 | 80 | cyano 28, uncertain 22, algae 21, clear 9 | state 2628, reading 2594, calpt 660, test 648, detect 648, cal 6, hello 3 |
| log_261130_130837.txt | 2026-11-30 13:08 → 13:11 | 0.7.0 | 6 | 2 | 2 | uncertain 1, clear 1 | calpt 440, state 22, reading 8, cal 4, hello 2, test 2, detect 2, error 1 |

### Session `log_261125_213833.txt`

- Started 2026-11-25 21:38:33, GUI protocol 4; firmware `sensor-test –`, bench protocol None; board `–`.
- Messages from the device: .
- Commands sent: 0 ().

**Timeline (connection events, sample labels set by the user, notes):**

| PC time | Label column | Kind | Text |
|---|---|---|---|
| 21:38:33 | unlabelled | INFO | console started |
| 21:39:03 | unlabelled | INFO | log closed |

### Session `log_261125_232725.txt`

- Started 2026-11-25 23:27:25, GUI protocol 4; firmware `sensor-test 0.5.0`, bench protocol 4; board `d1_mini`.
- Messages from the device: `reading` 3191, `state` 3128, `calpt` 1540, `test` 739, `detect` 189, `cal` 12, `hello` 5.
- Commands sent: 169 (`G` ×20, `o` ×15, `x` ×14, `T` ×13, `g` ×12, `b` ×10, `t` ×10, `pb100` ×8, `a` ×7, `pa100` ×7, `k` ×6, `pa90` ×5).

**Timeline (connection events, sample labels set by the user, notes):**

| PC time | Label column | Kind | Text |
|---|---|---|---|
| 23:27:25 | unlabelled | INFO | console started |
| 23:27:29 | unlabelled | INFO | connected to COM6 |
| 23:27:59 | clean | LABEL | clean |
| 23:31:50 | clean | INFO | connection closed: disconnected |
| 23:36:25 | clean | INFO | connected to COM6 |
| 23:37:45 | clean | INFO | connection closed: disconnected |
| 23:38:43 | clean | INFO | connected to COM6 |
| 23:39:11 | spirulina_high | LABEL | spirulina_high |
| 23:40:21 | spirulina_high | NOTE | dry spirulina |
| 23:41:02 | spirulina_high | NOTE | for before and next. First from one before that was just a somewhat reflective aluminium sheet |
| 23:42:54 | spirulina_high | NOTE | seems that high power values cause issues |
| 23:46:23 | clean | LABEL | clean |
| 23:46:25 | clean | NOTE | calibrating on water |
| 00:12:56 | clean | NOTE | problem with high usage seems to be resolved |
| 00:13:04 | clean | INFO | connection closed: disconnected |
| 00:14:56 | clean | INFO | connected to COM6 |
| 00:15:10 | spirulina_high | LABEL | spirulina_high |
| 00:15:29 | spirulina_high | NOTE | mixed now, deposits should be low for the first tests at least |
| 00:19:26 | spirulina_high | NOTE | it seems that it consistently gives undertain results. But it's at least consistent with it. |
| 00:20:27 | spirulina_high | INFO | connection closed: disconnected |
| 00:20:31 | spirulina_low | LABEL | spirulina_low |
| 00:23:32 | spirulina_low | INFO | connected to COM6 |
| 00:29:29 | spirulina_low | NOTE | seems to consistently get uncertain with a contaminated mostly clean water too. That might be good |
| 00:29:34 | spirulina_low | INFO | connection closed: disconnected |
| 00:29:55 | spirulina_low | INFO | log closed |

**Calibration summaries (`cal`, each distinct one once).** Grid letters per gain row (0.5x … 512x) and LED duty 10 … 100 %: `o` ok, `w` weak, `s` saturated, `u` unstable, `a` ambient light, `-` not measured.

- 23:27:29 · src `stored` · ok True · Calibration passed: 152 of 220 points usable · usable blue 72 / amber 80 · runs 5 · reason ``

```
gain    blue (10..100 %)   amber (10..100 %)
  0.5x  wwwwwwwwww           wwwwwwwwww
    1x  wwwwwwwwww           wwwwwwwwww
    2x  wwwwwwwwww           wwwwwwoooo
    4x  wwwwwooooo           wwwooooooo
    8x  wwoooooooo           wooooooooo
   16x  wooooooooo           oooooooooo
   32x  oooooooooo           oooooooooo
   64x  oooooooooo           oooooooooo
  128x  oooooooooo           oooooooooo
  256x  oooooooooo           oooooooooo
  512x  oooooooooo           oooooooooo
```

- 00:10:30 · src `run` · ok True · Calibration passed: 152 of 220 points usable · usable blue 72 / amber 80 · runs 5 · reason ``

```
gain    blue (10..100 %)   amber (10..100 %)
  0.5x  wwwwwwwwww           wwwwwwwwww
    1x  wwwwwwwwww           wwwwwwwwww
    2x  wwwwwwwwww           wwwwwwoooo
    4x  wwwwwooooo           wwwooooooo
    8x  wwoooooooo           wooooooooo
   16x  wooooooooo           oooooooooo
   32x  oooooooooo           oooooooooo
   64x  oooooooooo           oooooooooo
  128x  oooooooooo           oooooooooo
  256x  oooooooooo           oooooooooo
  512x  oooooooooo           oooooooooo
```


**Detection results per sample label** (the firmware's final answer per test; signals in percent rise over clean water for protocol 5/6, counts for protocol 4):

| Sample label | Tests | Runs | Final answers | `pc` (all runs) | `chl` (all runs) |
|---|---|---|---|---|---|
| unlabelled | 1 | 1 | clear 1 | 2 … 2 (median 2, n=1) | -1 … -1 (median -1, n=1) |
| clean | 22 | 58 | clear 19, uncertain (inconsistent) 2, cyano 1 | 0 … 787 (median 22, n=58) | -38 … 1157 (median -4.5, n=58) |
| spirulina_high | 9 | 89 | uncertain (inconsistent) 5, clear 3, cyano 1 | 5 … 1047 (median 232, n=89) | 5 … 297 (median 39, n=89) |
| spirulina_low | 5 | 41 | uncertain (amber_only) 3, clear 2 | 16 … 211 (median 56, n=41) | -23 … 3 (median -5, n=41) |

**Every final answer in this session** (time, label, answer, reason, the last run's signals and settings, number of runs, votes of all runs):

| Time | Label | State | Reason | chl | chl_min | pc | pc_min | ratio_pct | ratio_min_pct | Gain | Duty b/a | Runs | Votes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 23:27:55 | unlabelled | clear |  | -1 | 30 | 2 | 30 | 9999 | 40 | 64x | 20/20 | 1 | cl1 |
| 23:28:00 | clean | clear |  | -1 | 30 | 2 | 30 | 9999 | 40 | 64x | 20/20 | 1 | cl1 |
| 23:28:05 | clean | clear |  | -1 | 30 | 2 | 30 | 9999 | 40 | 64x | 20/20 | 1 | cl1 |
| 23:28:14 | clean | clear |  | -5 | 30 | 10 | 30 | 9999 | 40 | 64x | 100/100 | 1 | cl1 |
| 23:28:19 | clean | clear |  | -6 | 30 | 10 | 30 | 9999 | 40 | 64x | 100/100 | 1 | cl1 |
| 23:28:24 | clean | clear |  | -5 | 30 | 10 | 30 | 9999 | 40 | 64x | 100/100 | 1 | cl1 |
| 23:28:30 | clean | clear |  | -11 | 30 | 22 | 30 | 9999 | 40 | 128x | 100/100 | 1 | cl1 |
| 23:29:08 | clean | uncertain | inconsistent | -18 | 30 | 39 | 30 | 9999 | 40 | 512x | 50/50 | 13 | cl6 am7 |
| 23:29:54 | clean | uncertain | inconsistent | -18 | 30 | 40 | 30 | 9999 | 40 | 512x | 50/50 | 13 | cl6 am7 |
| 23:37:21 | clean | cyano |  | 580 | 30 | 398 | 30 | 68 | 40 | 512x | 50/50 | 13 | cy9 in4 |
| 23:40:03 | spirulina_high | cyano |  | 150 | 30 | 109 | 30 | 72 | 40 | 512x | 50/50 | 13 | al1 cy8 ne2 in2 |
| 23:42:13 | spirulina_high | clear |  | 8 | 30 | 6 | 30 | 75 | 40 | 64x | 20/20 | 1 | cl1 |
| 23:42:18 | spirulina_high | clear |  | 8 | 30 | 6 | 30 | 75 | 40 | 64x | 20/20 | 1 | cl1 |
| 23:42:23 | spirulina_high | clear |  | 8 | 30 | 5 | 30 | 62 | 40 | 64x | 20/20 | 1 | cl1 |
| 00:11:36 | clean | clear |  | 3 | 30 | 4 | 30 | 133 | 40 | 64x | 50/50 | 1 | cl1 |
| 00:11:41 | clean | clear |  | 2 | 30 | 4 | 30 | 200 | 40 | 64x | 50/50 | 1 | cl1 |
| 00:11:46 | clean | clear |  | 3 | 30 | 5 | 30 | 166 | 40 | 64x | 50/50 | 1 | cl1 |
| 00:11:55 | clean | clear |  | 6 | 30 | 9 | 30 | 150 | 40 | 64x | 100/100 | 1 | cl1 |
| 00:12:00 | clean | clear |  | 6 | 30 | 8 | 30 | 133 | 40 | 64x | 100/100 | 1 | cl1 |
| 00:12:06 | clean | clear |  | 1 | 30 | 0 | 30 | 0 | 40 | 128x | 100/100 | 1 | cl1 |
| 00:12:11 | clean | clear |  | 1 | 30 | 1 | 30 | 100 | 40 | 128x | 100/100 | 1 | cl1 |
| 00:12:16 | clean | clear |  | 1 | 30 | 1 | 30 | 100 | 40 | 128x | 100/100 | 1 | cl1 |
| 00:12:24 | clean | clear |  | 1 | 30 | 1 | 30 | 100 | 40 | 256x | 100/100 | 1 | cl1 |
| 00:12:29 | clean | clear |  | 1 | 30 | 1 | 30 | 100 | 40 | 256x | 100/100 | 1 | cl1 |
| 00:12:34 | clean | clear |  | 0 | 30 | 2 | 30 | 9999 | 40 | 256x | 100/100 | 1 | cl1 |
| 00:12:40 | clean | clear |  | 0 | 30 | 5 | 30 | 9999 | 40 | 512x | 100/100 | 1 | cl1 |
| 00:12:45 | clean | clear |  | 1 | 30 | 0 | 30 | 0 | 40 | 512x | 100/100 | 1 | cl1 |
| 00:16:17 | spirulina_high | uncertain | inconsistent | 49 | 30 | 424 | 30 | 865 | 40 | 512x | 50/50 | 13 | cy6 am7 |
| 00:16:52 | spirulina_high | uncertain | inconsistent | 46 | 30 | 446 | 30 | 969 | 40 | 512x | 50/50 | 13 | cy6 am7 |
| 00:17:35 | spirulina_high | uncertain | inconsistent | 44 | 30 | 456 | 30 | 1036 | 40 | 512x | 50/50 | 13 | cy6 am7 |
| 00:18:21 | spirulina_high | uncertain | inconsistent | 46 | 30 | 467 | 30 | 1015 | 40 | 512x | 50/50 | 13 | cy6 am7 |
| 00:20:11 | spirulina_high | uncertain | inconsistent | 54 | 30 | 541 | 30 | 1001 | 40 | 512x | 50/50 | 13 | cy6 am4 ne3 |
| 00:23:52 | spirulina_low | clear |  | 1 | 30 | 16 | 30 | 1600 | 40 | 64x | 50/50 | 1 | cl1 |
| 00:23:58 | spirulina_low | clear |  | 1 | 30 | 16 | 30 | 1600 | 40 | 64x | 50/50 | 1 | cl1 |
| 00:24:41 | spirulina_low | uncertain | amber_only | -10 | 30 | 94 | 30 | 9999 | 40 | 512x | 50/50 | 13 | am13 |
| 00:28:04 | spirulina_low | uncertain | amber_only | -11 | 30 | 107 | 30 | 9999 | 40 | 512x | 50/50 | 13 | am13 |
| 00:28:53 | spirulina_low | uncertain | amber_only | -10 | 30 | 108 | 30 | 9999 | 40 | 512x | 50/50 | 13 | am13 |

**Mean dark-subtracted spectra** (`diff = lit − dark`, counts) per sample label and setting, all runs. Under blue the LED's own light is F2/F3 and chlorophyll fluorescence is F8; under amber the LED is F5/F6, phycocyanin F7 and chlorophyll F8.

| Label | Gain | Duty b/a | Runs | diff_blue F1…NIR | diff_amber F1…NIR | F8/F3 blue | F8/F6 amber | F7/F6 amber |
|---|---|---|---|---|---|---|---|---|
| clean | 0.5x | 10/10 | 5 | 0 1 1 0 0 0 0 0 1 0 | 0 0 0 0 1 1 0 0 1 0 | 0.000 | 0.000 | 0.000 |
| clean | 0.5x | 20/20 | 5 | 0 1 1 0 0 0 0 0 2 0 | 0 0 0 0 1 2 0 0 1 0 | 0.000 | 0.000 | 0.000 |
| clean | 0.5x | 30/30 | 5 | 0 2 2 0 0 0 0 0 2 0 | 0 0 0 0 2 4 0 0 2 0 | 0.000 | 0.000 | 0.000 |
| clean | 0.5x | 40/40 | 5 | 0 2 3 0 0 0 0 0 3 0 | 0 0 0 0 2 5 0 0 2 0 | 0.000 | 0.000 | 0.000 |
| clean | 0.5x | 50/50 | 5 | 0 3 3 0 0 0 0 0 4 0 | 0 0 0 0 3 6 0 0 3 0 | 0.000 | 0.000 | 0.000 |
| clean | 0.5x | 60/60 | 5 | 0 4 4 0 0 0 0 0 5 0 | 0 0 0 0 3 7 0 0 3 0 | 0.000 | 0.000 | 0.000 |
| clean | 0.5x | 70/70 | 5 | 0 4 4 0 0 0 0 0 6 0 | 0 0 0 0 4 8 0 0 4 0 | 0.000 | 0.000 | 0.000 |
| clean | 0.5x | 80/80 | 5 | 0 5 5 0 0 0 0 0 6 0 | 0 0 0 0 4 9 1 0 4 0 | 0.000 | 0.000 | 0.111 |
| clean | 0.5x | 90/90 | 5 | 0 5 6 1 0 0 0 0 7 0 | 0 0 0 0 4 10 1 0 4 0 | 0.000 | 0.000 | 0.100 |
| clean | 0.5x | 100/100 | 5 | 0 6 6 1 0 0 0 0 8 0 | 0 0 0 0 5 11 1 0 5 0 | 0.000 | 0.000 | 0.091 |
| clean | 128x | 10/10 | 5 | 7 150 162 14 6 5 8 10 208 4 | 5 4 10 4 131 297 16 6 132 10 | 0.062 | 0.020 | 0.054 |
| clean | 128x | 20/20 | 5 | 14 290 313 26 12 10 16 19 402 8 | 9 8 19 9 252 575 30 11 256 19 | 0.061 | 0.019 | 0.052 |
| clean | 128x | 30/30 | 5 | 21 431 464 39 18 15 24 28 596 12 | 14 12 28 13 373 852 45 16 379 28 | 0.060 | 0.019 | 0.053 |
| clean | 128x | 40/40 | 5 | 28 572 617 52 24 19 32 37 792 15 | 18 16 37 17 495 1132 60 21 505 38 | 0.060 | 0.019 | 0.053 |
| clean | 128x | 50/50 | 11 | 53 1352 1084 84 42 37 59 74 1568 25 | 37 31 75 36 1072 2210 91 40 1117 84 | 0.068 | 0.018 | 0.041 |
| clean | 128x | 60/60 | 5 | 41 852 922 78 35 29 48 55 1179 23 | 26 23 55 24 732 1683 90 31 745 56 | 0.060 | 0.018 | 0.053 |
| clean | 128x | 70/70 | 5 | 50 1045 1122 95 43 35 58 67 1439 29 | 31 28 66 29 870 2008 107 37 890 67 | 0.060 | 0.018 | 0.053 |
| clean | 128x | 80/80 | 5 | 59 1231 1316 112 51 42 69 79 1702 33 | 37 34 79 35 1040 2414 130 44 1070 81 | 0.060 | 0.018 | 0.054 |
| clean | 128x | 90/90 | 5 | 68 1415 1510 129 59 48 79 90 1950 38 | 42 38 89 39 1175 2736 148 49 1211 91 | 0.060 | 0.018 | 0.054 |
| clean | 128x | 100/100 | 15 | 100 2424 2071 166 81 69 112 137 2922 49 | 66 57 137 64 1893 4044 180 73 1984 150 | 0.066 | 0.018 | 0.045 |
| clean | 16x | 10/10 | 5 | 1 19 21 2 1 1 2 2 27 1 | 1 1 2 1 17 37 2 1 17 2 | 0.095 | 0.027 | 0.054 |
| clean | 16x | 20/20 | 5 | 2 38 41 4 2 2 2 3 52 1 | 2 1 3 1 31 72 3 1 32 2 | 0.073 | 0.014 | 0.042 |
| clean | 16x | 30/30 | 5 | 3 56 60 5 3 2 4 4 77 2 | 2 2 4 2 47 106 6 2 48 4 | 0.067 | 0.019 | 0.057 |
| clean | 16x | 40/40 | 5 | 4 74 80 7 3 3 5 5 103 2 | 3 2 5 2 62 141 8 3 63 5 | 0.062 | 0.021 | 0.057 |
| clean | 16x | 50/50 | 5 | 5 93 101 9 4 4 6 6 129 3 | 3 3 6 3 77 178 10 4 79 6 | 0.059 | 0.022 | 0.056 |
| clean | 16x | 60/60 | 5 | 6 111 121 11 5 4 7 8 155 3 | 4 3 7 3 92 212 12 4 94 8 | 0.066 | 0.019 | 0.057 |
| clean | 16x | 70/70 | 5 | 7 130 141 12 6 5 8 9 181 4 | 3 4 8 3 107 247 14 5 110 9 | 0.064 | 0.020 | 0.057 |
| clean | 16x | 80/80 | 5 | 8 149 162 14 7 5 9 10 207 4 | 5 4 10 4 122 282 16 6 126 10 | 0.062 | 0.021 | 0.057 |
| clean | 16x | 90/90 | 5 | 8 167 182 16 7 6 10 11 232 5 | 5 5 11 5 136 316 17 6 140 10 | 0.060 | 0.019 | 0.054 |
| clean | 16x | 100/100 | 5 | 9 185 202 17 8 7 11 12 257 6 | 6 5 12 5 150 349 19 7 155 12 | 0.059 | 0.020 | 0.054 |
| clean | 1x | 10/10 | 5 | 0 2 1 0 0 1 0 0 1 1 | 0 1 0 0 1 3 0 0 1 0 | 0.000 | 0.000 | 0.000 |
| clean | 1x | 20/20 | 5 | 0 3 2 0 0 1 0 0 3 0 | 0 1 0 0 2 5 0 0 2 0 | 0.000 | 0.000 | 0.000 |
| clean | 1x | 30/30 | 5 | 0 4 3 0 0 1 0 0 4 1 | 0 1 0 0 3 7 0 0 3 0 | 0.000 | 0.000 | 0.000 |
| clean | 1x | 40/40 | 5 | 0 5 5 0 0 1 0 0 6 0 | 0 1 0 0 4 10 0 0 4 0 | 0.000 | 0.000 | 0.000 |
| clean | 1x | 50/50 | 5 | 0 6 6 0 0 1 0 0 8 1 | 0 1 0 0 5 11 0 0 5 0 | 0.000 | 0.000 | 0.000 |
| clean | 1x | 60/60 | 5 | 0 7 7 0 0 1 0 0 9 1 | 0 1 0 0 5 14 0 0 6 1 | 0.000 | 0.000 | 0.000 |
| clean | 1x | 70/70 | 5 | 0 8 8 0 0 1 0 0 11 0 | 0 1 0 0 6 15 0 0 7 0 | 0.000 | 0.000 | 0.000 |
| clean | 1x | 80/80 | 5 | 0 9 9 0 0 1 0 0 12 0 | 0 1 0 0 7 18 1 0 8 1 | 0.000 | 0.000 | 0.056 |
| clean | 1x | 90/90 | 5 | 0 11 11 1 0 1 0 0 14 1 | 0 1 0 0 8 20 1 0 8 1 | 0.000 | 0.000 | 0.050 |
| clean | 1x | 100/100 | 5 | 0 12 12 1 0 1 0 0 15 0 | 0 1 0 0 9 22 1 0 10 0 | 0.000 | 0.000 | 0.045 |
| clean | 256x | 10/10 | 5 | 16 338 354 30 14 11 18 21 457 8 | 10 9 21 10 284 653 34 12 287 21 | 0.059 | 0.018 | 0.052 |
| clean | 256x | 20/20 | 5 | 31 647 679 57 26 21 35 41 880 17 | 20 18 41 18 549 1262 66 23 556 42 | 0.060 | 0.018 | 0.052 |
| clean | 256x | 30/30 | 5 | 46 961 1010 86 39 32 53 61 1304 26 | 29 26 60 27 811 1867 98 34 821 62 | 0.060 | 0.018 | 0.052 |
| clean | 256x | 40/40 | 5 | 61 1279 1346 114 52 43 70 81 1736 34 | 38 34 80 36 1076 2479 131 45 1089 83 | 0.060 | 0.018 | 0.053 |
| clean | 256x | 50/50 | 11 | 109 2763 2210 173 87 75 121 150 3184 51 | 75 64 152 73 2172 4426 187 81 2251 172 | 0.068 | 0.018 | 0.042 |
| clean | 256x | 60/60 | 5 | 91 1913 2017 171 78 64 105 121 2598 51 | 57 51 119 53 1587 3677 195 67 1615 123 | 0.060 | 0.018 | 0.053 |
| clean | 256x | 70/70 | 5 | 107 2232 2356 201 91 75 123 141 3034 60 | 66 59 139 62 1841 4276 228 78 1876 143 | 0.060 | 0.018 | 0.053 |
| clean | 256x | 80/80 | 5 | 122 2548 2693 230 104 85 140 161 3465 69 | 75 67 158 70 2084 4860 260 87 2129 162 | 0.060 | 0.018 | 0.053 |
| clean | 256x | 90/90 | 5 | 137 2864 3029 259 117 96 158 182 3905 78 | 84 75 176 78 2329 5448 292 98 2386 182 | 0.060 | 0.018 | 0.054 |
| clean | 256x | 100/100 | 15 | 197 4805 4081 327 159 136 220 270 5747 98 | 130 112 269 126 3735 7300 354 143 3900 297 | 0.066 | 0.020 | 0.048 |
| clean | 2x | 10/10 | 5 | 0 3 2 0 0 1 0 0 3 1 | 0 1 0 0 2 5 0 0 2 1 | 0.000 | 0.000 | 0.000 |
| clean | 2x | 20/20 | 5 | 0 4 5 0 0 0 0 0 6 0 | 0 1 0 0 4 10 0 0 4 1 | 0.000 | 0.000 | 0.000 |
| clean | 2x | 30/30 | 5 | 0 8 7 0 0 1 0 0 9 0 | 0 1 0 0 6 14 0 0 6 1 | 0.000 | 0.000 | 0.000 |
| clean | 2x | 40/40 | 5 | 0 10 10 1 0 1 0 0 13 1 | 0 1 0 0 8 19 1 0 8 0 | 0.000 | 0.000 | 0.053 |
| clean | 2x | 50/50 | 5 | 0 12 13 1 0 1 0 0 16 0 | 0 1 0 0 10 23 1 0 10 0 | 0.000 | 0.000 | 0.043 |
| clean | 2x | 60/60 | 5 | 0 15 15 1 0 1 0 1 19 1 | 0 1 1 0 12 27 1 0 12 0 | 0.067 | 0.000 | 0.037 |
| clean | 2x | 70/70 | 5 | 0 17 18 1 0 1 1 1 23 1 | 0 1 1 0 14 32 1 0 14 2 | 0.056 | 0.000 | 0.031 |
| clean | 2x | 80/80 | 5 | 1 19 20 1 0 1 1 1 26 0 | 0 1 1 0 15 37 2 0 16 1 | 0.050 | 0.000 | 0.054 |
| clean | 2x | 90/90 | 5 | 1 22 23 2 1 1 1 1 29 0 | 0 1 1 0 17 41 2 0 18 2 | 0.043 | 0.000 | 0.049 |
| clean | 2x | 100/100 | 5 | 1 23 25 2 1 0 1 1 32 0 | 0 0 1 0 19 44 2 0 19 1 | 0.040 | 0.000 | 0.045 |
| clean | 32x | 10/10 | 5 | 2 40 43 4 2 2 2 3 55 1 | 1 1 3 1 33 76 4 1 34 2 | 0.070 | 0.013 | 0.053 |
| clean | 32x | 20/20 | 5 | 4 77 82 7 3 3 5 5 106 2 | 3 2 5 2 64 146 8 3 65 5 | 0.061 | 0.021 | 0.055 |
| clean | 32x | 30/30 | 5 | 6 113 122 11 5 4 7 8 157 3 | 3 3 7 3 94 216 12 4 97 8 | 0.066 | 0.019 | 0.056 |
| clean | 32x | 40/40 | 5 | 8 150 162 14 6 5 8 9 208 4 | 4 4 9 4 126 287 16 6 128 10 | 0.056 | 0.021 | 0.056 |
| clean | 32x | 50/50 | 5 | 9 186 201 17 8 7 11 12 259 5 | 6 5 12 5 156 357 19 7 159 12 | 0.060 | 0.020 | 0.053 |
| clean | 32x | 60/60 | 5 | 11 223 241 21 10 8 13 15 309 6 | 7 6 14 6 185 426 23 8 190 15 | 0.062 | 0.019 | 0.054 |
| clean | 32x | 70/70 | 5 | 13 259 281 24 11 9 14 17 361 7 | 8 7 16 7 215 496 27 9 221 17 | 0.060 | 0.018 | 0.054 |
| clean | 32x | 80/80 | 5 | 14 294 320 27 12 10 17 19 411 8 | 9 8 19 8 244 562 30 11 251 19 | 0.059 | 0.020 | 0.053 |
| clean | 32x | 90/90 | 5 | 16 329 358 30 14 11 19 22 459 9 | 10 9 21 9 271 629 34 12 281 22 | 0.061 | 0.019 | 0.054 |
| clean | 32x | 100/100 | 5 | 18 360 393 34 15 12 21 24 503 10 | 11 10 23 10 297 690 38 13 308 24 | 0.061 | 0.019 | 0.055 |
| clean | 4x | 10/10 | 5 | 0 5 5 0 0 0 0 0 7 0 | 0 0 0 0 4 9 0 0 4 0 | 0.000 | 0.000 | 0.000 |
| clean | 4x | 20/20 | 5 | 0 9 10 1 0 0 0 1 13 0 | 0 0 0 0 8 18 1 0 8 0 | 0.100 | 0.000 | 0.056 |
| clean | 4x | 30/30 | 5 | 1 14 15 1 0 0 1 1 19 0 | 0 0 1 0 12 27 1 0 12 0 | 0.067 | 0.000 | 0.037 |
| clean | 4x | 40/40 | 5 | 1 18 20 2 1 0 1 1 26 0 | 0 0 1 0 16 37 2 1 16 1 | 0.050 | 0.027 | 0.054 |
| clean | 4x | 50/50 | 5 | 1 23 25 2 1 0 1 1 32 0 | 1 0 1 1 20 46 2 1 20 1 | 0.040 | 0.022 | 0.043 |
| clean | 4x | 60/60 | 5 | 1 28 30 2 1 0 1 2 39 0 | 1 0 2 1 24 54 3 1 24 2 | 0.067 | 0.019 | 0.056 |
| clean | 4x | 70/70 | 5 | 1 32 35 3 1 1 2 2 45 1 | 1 0 2 1 27 63 3 1 28 2 | 0.057 | 0.016 | 0.048 |
| clean | 4x | 80/80 | 5 | 2 37 40 3 1 1 2 2 52 1 | 1 1 2 1 31 72 4 1 32 2 | 0.050 | 0.014 | 0.056 |
| clean | 4x | 90/90 | 5 | 2 42 46 4 2 1 2 3 58 1 | 1 1 2 1 35 81 4 1 36 2 | 0.065 | 0.012 | 0.049 |
| clean | 4x | 100/100 | 5 | 2 46 50 4 2 1 2 3 64 1 | 1 1 3 1 38 89 5 1 39 3 | 0.060 | 0.011 | 0.056 |
| clean | 512x | 10/10 | 5 | 31 667 689 59 27 22 36 42 889 15 | 20 18 41 19 554 1280 67 24 558 42 | 0.061 | 0.019 | 0.052 |
| clean | 512x | 20/20 | 5 | 61 1286 1329 114 51 43 69 81 1718 32 | 38 34 79 36 1071 2475 129 46 1076 81 | 0.061 | 0.019 | 0.052 |
| clean | 512x | 30/30 | 5 | 90 1905 1970 169 77 64 103 119 2547 49 | 57 51 117 52 1582 3662 190 66 1592 121 | 0.060 | 0.018 | 0.052 |
| clean | 512x | 40/40 | 5 | 120 2529 2622 225 102 84 137 159 3381 65 | 75 67 156 70 2095 4859 254 88 2110 161 | 0.061 | 0.018 | 0.052 |
| clean | 512x | 50/50 | 11 | 212 4971 4280 339 170 148 235 294 5768 100 | 146 126 296 144 4227 7303 363 159 4346 336 | 0.069 | 0.022 | 0.050 |
| clean | 512x | 60/60 | 5 | 179 3764 3910 336 153 126 204 237 5040 100 | 111 99 231 103 3083 7194 378 130 3117 238 | 0.061 | 0.018 | 0.053 |
| clean | 512x | 70/70 | 5 | 209 4388 4561 392 178 147 238 277 5876 118 | 129 116 269 119 3573 8368 441 151 3617 278 | 0.061 | 0.018 | 0.053 |
| clean | 512x | 80/80 | 5 | 239 5000 5208 449 204 169 273 316 6703 134 | 146 131 306 136 4051 9520 503 172 4110 316 | 0.061 | 0.018 | 0.053 |
| clean | 512x | 90/90 | 5 | 267 5604 5843 503 229 189 306 355 7533 151 | 164 148 342 152 4519 10658 565 191 4602 353 | 0.061 | 0.018 | 0.053 |
| clean | 512x | 100/100 | 14 | 391 7570 7838 645 315 273 434 537 9459 189 | 260 225 531 252 6565 11999 691 284 6740 592 | 0.069 | 0.024 | 0.058 |
| clean | 64x | 10/10 | 5 | 4 76 82 7 3 3 4 5 106 2 | 2 2 5 2 65 149 8 3 67 5 | 0.061 | 0.020 | 0.054 |
| clean | 64x | 20/20 | 7 | 7 144 156 13 6 5 8 9 204 4 | 5 4 9 4 123 282 15 5 129 9 | 0.058 | 0.018 | 0.053 |
| clean | 64x | 30/30 | 5 | 10 217 235 20 9 7 12 14 302 6 | 7 6 14 6 186 425 23 8 190 14 | 0.060 | 0.019 | 0.054 |
| clean | 64x | 40/40 | 5 | 14 288 312 26 12 10 16 19 401 8 | 9 8 18 8 247 564 30 10 253 19 | 0.061 | 0.018 | 0.053 |
| clean | 64x | 50/50 | 9 | 23 568 497 40 19 16 27 32 692 12 | 16 14 33 15 463 983 44 18 477 36 | 0.064 | 0.018 | 0.045 |
| clean | 64x | 60/60 | 5 | 20 426 462 39 18 15 24 27 594 12 | 13 12 27 12 363 834 44 15 372 28 | 0.058 | 0.018 | 0.053 |
| clean | 64x | 70/70 | 5 | 24 495 539 46 21 17 28 32 691 14 | 15 14 32 14 421 969 52 18 433 33 | 0.059 | 0.019 | 0.054 |
| clean | 64x | 80/80 | 5 | 27 565 616 52 24 19 32 37 789 16 | 17 15 36 16 478 1104 59 20 492 37 | 0.060 | 0.018 | 0.053 |
| clean | 64x | 90/90 | 5 | 31 637 695 59 27 22 36 41 889 18 | 19 17 41 18 538 1245 67 23 553 42 | 0.059 | 0.018 | 0.054 |
| clean | 64x | 100/100 | 10 | 34 708 771 66 30 24 40 46 1005 20 | 21 19 45 20 591 1370 75 25 621 47 | 0.060 | 0.018 | 0.055 |
| clean | 8x | 10/10 | 5 | 0 10 10 1 0 0 1 1 13 0 | 0 0 1 0 8 18 1 0 8 1 | 0.100 | 0.000 | 0.056 |
| clean | 8x | 20/20 | 5 | 1 18 20 2 1 1 1 1 26 0 | 1 1 1 1 16 36 2 1 16 1 | 0.050 | 0.028 | 0.056 |
| clean | 8x | 30/30 | 5 | 1 28 30 3 1 1 2 2 38 1 | 1 1 2 1 23 53 3 1 24 2 | 0.067 | 0.019 | 0.057 |
| clean | 8x | 40/40 | 5 | 2 37 40 3 2 1 2 2 51 1 | 1 1 2 1 31 71 4 1 32 2 | 0.050 | 0.014 | 0.056 |
| clean | 8x | 50/50 | 5 | 2 45 50 4 2 2 3 3 63 1 | 1 1 3 1 38 88 5 2 39 3 | 0.060 | 0.023 | 0.057 |
| clean | 8x | 60/60 | 5 | 3 54 59 5 2 2 3 3 75 1 | 2 1 3 1 46 105 6 2 47 4 | 0.051 | 0.019 | 0.057 |
| clean | 8x | 70/70 | 5 | 3 64 69 6 3 2 4 4 88 2 | 2 2 4 2 53 122 7 2 55 4 | 0.058 | 0.016 | 0.057 |
| clean | 8x | 80/80 | 5 | 3 72 79 7 3 2 4 5 101 2 | 2 2 5 2 60 139 7 3 62 5 | 0.063 | 0.022 | 0.050 |
| clean | 8x | 90/90 | 5 | 4 81 89 8 3 3 5 5 114 2 | 2 2 5 2 68 157 8 3 70 5 | 0.056 | 0.019 | 0.051 |
| clean | 8x | 100/100 | 5 | 4 90 99 8 4 3 5 6 126 2 | 3 2 6 2 74 173 9 3 77 6 | 0.061 | 0.017 | 0.052 |
| spirulina_high | 128x | 50/50 | 13 | 42 902 954 81 37 31 55 68 1217 24 | 27 25 52 25 623 1477 186 160 725 58 | 0.071 | 0.108 | 0.126 |
| spirulina_high | 128x | 100/100 | 15 | 81 1742 1874 160 73 60 107 132 2383 49 | 52 48 100 48 1183 2841 370 318 1401 113 | 0.070 | 0.112 | 0.130 |
| spirulina_high | 256x | 50/50 | 14 | 84 1888 1926 162 75 63 110 136 2452 49 | 55 51 106 51 1303 3063 354 301 1469 119 | 0.071 | 0.098 | 0.116 |
| spirulina_high | 256x | 100/100 | 12 | 163 3564 3745 319 146 121 214 265 4757 97 | 104 97 200 96 2413 5781 715 611 2802 226 | 0.071 | 0.106 | 0.124 |
| spirulina_high | 512x | 50/50 | 14 | 165 3706 3730 317 147 124 214 266 4742 95 | 108 101 207 99 2547 6028 688 589 2846 232 | 0.071 | 0.098 | 0.114 |
| spirulina_high | 512x | 100/100 | 12 | 318 7003 7261 623 286 239 415 518 9185 186 | 203 192 390 187 4705 11270 1388 1194 5424 441 | 0.071 | 0.106 | 0.123 |
| spirulina_high | 64x | 20/20 | 3 | 12 324 259 20 10 9 15 18 336 6 | 8 7 17 8 234 502 19 10 212 17 | 0.069 | 0.020 | 0.038 |
| spirulina_high | 64x | 50/50 | 2 | 18 396 460 39 18 15 26 32 572 12 | 12 12 24 12 273 658 96 86 336 27 | 0.070 | 0.131 | 0.146 |
| spirulina_high | 64x | 100/100 | 3 | 60 1555 1263 99 49 43 71 88 1632 29 | 39 33 82 35 1087 2379 91 47 1002 79 | 0.070 | 0.020 | 0.038 |
| spirulina_low | 128x | 50/50 | 6 | 29 717 766 62 30 22 42 49 1024 20 | 21 19 42 19 539 1246 110 62 615 46 | 0.064 | 0.050 | 0.088 |
| spirulina_low | 128x | 100/100 | 7 | 57 1410 1518 123 58 44 82 96 2023 39 | 40 36 82 38 1048 2443 215 121 1199 91 | 0.063 | 0.050 | 0.088 |
| spirulina_low | 256x | 50/50 | 6 | 57 1418 1505 122 58 44 81 96 2011 39 | 41 37 82 38 1068 2477 216 122 1211 92 | 0.064 | 0.049 | 0.087 |
| spirulina_low | 256x | 100/100 | 6 | 112 2795 2983 243 114 87 160 189 3981 78 | 80 71 160 74 2070 4845 425 238 2365 179 | 0.063 | 0.049 | 0.088 |
| spirulina_low | 512x | 50/50 | 6 | 111 2788 2917 240 114 88 159 188 3894 76 | 80 72 159 74 2073 4842 419 239 2334 180 | 0.064 | 0.049 | 0.087 |
| spirulina_low | 512x | 100/100 | 6 | 219 5488 5776 474 222 171 312 369 7690 148 | 155 139 311 143 4028 9496 823 464 4572 350 | 0.064 | 0.049 | 0.087 |
| spirulina_low | 64x | 50/50 | 2 | 14 352 382 31 14 11 20 24 504 10 | 10 9 20 10 268 618 53 30 304 23 | 0.063 | 0.049 | 0.086 |

### Session `log_261126_133419.txt`

- Started 2026-11-26 13:34:19, GUI protocol 5; firmware `sensor-test 0.6.0`, bench protocol 5; board `d1_mini`.
- Messages from the device: `state` 3666, `reading` 3584, `calpt` 1540, `test` 895, `detect` 345, `cal` 13, `hello` 6.
- Commands sent: 87 (`t` ×22, `o` ×12, `b` ×7, `k` ×6, `s` ×6, `pb100` ×6, `pa100` ×6, `a` ×5, `v` ×5, `G` ×5, `T` ×3, `x` ×3).

**Timeline (connection events, sample labels set by the user, notes):**

| PC time | Label column | Kind | Text |
|---|---|---|---|
| 13:34:19 | unlabelled | INFO | console started |
| 13:34:22 | unlabelled | INFO | connected to COM9 |
| 13:34:37 | clean | LABEL | clean |
| 14:02:14 | clean | NOTE | moved water |
| 14:03:35 | clean | NOTE | no signal even with water being moved |
| 14:05:12 | clean | INFO | connection closed: connection lost: GetOverlappedResult failed (PermissionError(13, 'Access is denied.', None, 5)) |
| 14:06:05 | clean | INFO | connected to COM9 |
| 14:06:12 | spirulina_high | LABEL | spirulina_high |
| 14:08:07 | spirulina_high | NOTE | this is better but the it's Spirulina so it should be detecting the cyanobacteria |
| 14:08:17 | spirulina_high | INFO | connection closed: disconnected |
| 14:09:10 | spirulina_high | INFO | connected to COM9 |
| 14:09:20 | spirulina_low | LABEL | spirulina_low |
| 14:10:11 | spirulina_low | NOTE | ok so for lower ammounts it detected it |
| 14:11:55 | spirulina_low | NOTE | good, I shaked it a bit for this run |
| 14:12:35 | spirulina_low | NOTE | still good |
| 14:12:37 | spirulina_low | INFO | connection closed: disconnected |
| 14:13:46 | spirulina_low | INFO | connected to COM9 |
| 14:14:00 | spirulina_high | LABEL | spirulina_high |
| 14:14:45 | spirulina_high | NOTE | this is for the high ammount. This is good |
| 14:24:01 | spirulina_high | NOTE | seems to be somewhat consistent |
| 14:24:07 | spirulina_high | INFO | connection closed: connection lost: GetOverlappedResult failed (PermissionError(13, 'Access is denied.', None, 5)) |
| 14:25:05 | spirulina_high | INFO | connected to COM9 |
| 14:25:15 | spirulina_low | LABEL | spirulina_low |
| 14:25:45 | spirulina_low | NOTE | I put it back in the contaminated water from before. This will have a higher concentration thatn the previous low |
| 14:32:23 | spirulina_low | NOTE | seems pretty consistent |
| 14:32:29 | spirulina_low | INFO | connection closed: disconnected |
| 14:41:32 | spirulina_low | INFO | connected to COM9 |
| 14:41:47 | clean | LABEL | clean |
| 14:41:57 | clean | NOTE | this is new clean water |
| 14:42:52 | clean | NOTE | i shook the water a bit |
| 14:43:51 | clean | NOTE | it seems that if the water is shaking there are issues. |
| 14:44:10 | clean | NOTE | no shaking is fine |
| 14:44:17 | clean | INFO | connection closed: disconnected |
| 14:44:21 | clean | INFO | log closed |

**Calibration summaries (`cal`, each distinct one once).** Grid letters per gain row (0.5x … 512x) and LED duty 10 … 100 %: `o` ok, `w` weak, `s` saturated, `u` unstable, `a` ambient light, `-` not measured.

- 13:34:22 · src `stored` · ok True · Calibration passed: 152 of 220 points usable · usable blue 72 / amber 80 · runs 5 · reason ``

```
gain    blue (10..100 %)   amber (10..100 %)
  0.5x  wwwwwwwwww           wwwwwwwwww
    1x  wwwwwwwwww           wwwwwwwwww
    2x  wwwwwwwwww           wwwwwwoooo
    4x  wwwwwooooo           wwwooooooo
    8x  wwoooooooo           wooooooooo
   16x  wooooooooo           oooooooooo
   32x  oooooooooo           oooooooooo
   64x  oooooooooo           oooooooooo
  128x  oooooooooo           oooooooooo
  256x  oooooooooo           oooooooooo
  512x  oooooooooo           oooooooooo
```

- 13:58:54 · src `run` · ok True · Calibration passed: 154 of 220 points usable · usable blue 74 / amber 80 · runs 5 · reason ``

```
gain    blue (10..100 %)   amber (10..100 %)
  0.5x  wwwwwwwwww           wwwwwwwwww
    1x  wwwwwwwwww           wwwwwwwwww
    2x  wwwwwwwwwo           wwwwwwoooo
    4x  wwwwoooooo           wwwooooooo
    8x  wwoooooooo           wooooooooo
   16x  wooooooooo           oooooooooo
   32x  oooooooooo           oooooooooo
   64x  oooooooooo           oooooooooo
  128x  oooooooooo           oooooooooo
  256x  oooooooooo           oooooooooo
  512x  oooooooooo           oooooooooo
```

- 14:06:08 · src `stored` · ok True · Calibration passed: 154 of 220 points usable · usable blue 74 / amber 80 · runs 5 · reason ``

```
gain    blue (10..100 %)   amber (10..100 %)
  0.5x  wwwwwwwwww           wwwwwwwwww
    1x  wwwwwwwwww           wwwwwwwwww
    2x  wwwwwwwwwo           wwwwwwoooo
    4x  wwwwoooooo           wwwooooooo
    8x  wwoooooooo           wooooooooo
   16x  wooooooooo           oooooooooo
   32x  oooooooooo           oooooooooo
   64x  oooooooooo           oooooooooo
  128x  oooooooooo           oooooooooo
  256x  oooooooooo           oooooooooo
  512x  oooooooooo           oooooooooo
```


**Detection results per sample label** (the firmware's final answer per test; signals in percent rise over clean water for protocol 5/6, counts for protocol 4):

| Sample label | Tests | Runs | Final answers | `chl_amber` (all runs) | `chl_blue` (all runs) | `pc_amber` (all runs) | Runs with `chl_amber` ≥ 100 % and ≥ its threshold * |
|---|---|---|---|---|---|---|---|
| clean | 22 | 38 | clear 19, uncertain (low_reflection) 2, uncertain (pc_only) 1 | -33 … 12 (median 1, n=38) | -54 … 66 (median -1, n=38) | -10 … 372 (median 8, n=38) | 0 / 38 |
| spirulina_high | 17 | 145 | cyano 8, uncertain (near_threshold) 5, algae 2, uncertain (low_reflection) 1, uncertain (inconsistent) 1 | 246 … 2167 (median 287, n=145) | 15 … 45 (median 21, n=145) | 27 … 717 (median 44, n=145) | 145 / 145 |
| spirulina_low | 18 | 162 | cyano 18 | 169 … 267 (median 215, n=162) | 2 … 14 (median 6, n=162) | 48 … 89 (median 57, n=162) | 162 / 162 |

\* Offline count for this report, not the firmware's output: how many runs would pass the final rule's cyanobacteria threshold (protocol 6: `chl_amber` ≥ max(100 %, noise threshold)). The answers in the table are what this firmware version decided at the time.

**Every final answer in this session** (time, label, answer, reason, the last run's signals and settings, number of runs, votes of all runs):

| Time | Label | State | Reason | chl_amber | chl_amber_min | chl_blue | chl_blue_min | pc_amber | pc_amber_min | refl_blue | refl_amber | Gain | Duty b/a | Runs | Votes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 13:34:41 | clean | clear |  | 1 | 50 | -3 | 40 | 18 | 40 | 131 | 107 | 64x | 100/100 | 1 | cl1 |
| 14:01:26 | clean | clear |  | 1 | 50 | 1 | 40 | -2 | 40 | 98 | 99 | 64x | 100/100 | 1 | cl1 |
| 14:01:32 | clean | clear |  | 1 | 50 | 0 | 40 | -1 | 40 | 98 | 99 | 64x | 100/100 | 1 | cl1 |
| 14:02:08 | clean | clear |  | -1 | 50 | 3 | 40 | -6 | 40 | 97 | 108 | 64x | 100/100 | 1 | cl1 |
| 14:02:17 | clean | clear |  | -1 | 50 | 3 | 40 | -7 | 40 | 100 | 108 | 64x | 100/100 | 1 | cl1 |
| 14:02:29 | clean | clear |  | -1 | 50 | 7 | 40 | -10 | 40 | 90 | 116 | 64x | 100/100 | 1 | cl1 |
| 14:03:10 | clean | clear |  | 2 | 50 | 0 | 40 | -3 | 40 | 96 | 94 | 64x | 100/100 | 1 | cl1 |
| 14:06:45 | spirulina_high | algae |  | 257 | 57 | 25 | 40 | 29 | 40 | 84 | 93 | 64x | 30/30 | 9 | al9 |
| 14:07:41 | spirulina_high | algae |  | 282 | 50 | 24 | 40 | 31 | 40 | 83 | 92 | 128x | 30/30 | 9 | al9 |
| 14:09:52 | spirulina_low | cyano |  | 231 | 57 | 11 | 40 | 50 | 40 | 90 | 80 | 64x | 30/30 | 9 | cy9 |
| 14:10:50 | spirulina_low | cyano |  | 192 | 57 | 9 | 40 | 81 | 40 | 81 | 80 | 64x | 30/30 | 9 | cy9 |
| 14:12:29 | spirulina_low | cyano |  | 224 | 50 | 11 | 40 | 81 | 40 | 82 | 80 | 128x | 30/30 | 9 | cy9 |
| 14:14:31 | spirulina_high | cyano |  | 250 | 57 | 29 | 40 | 51 | 40 | 68 | 82 | 64x | 30/30 | 9 | cy9 |
| 14:15:14 | spirulina_high | cyano |  | 246 | 57 | 20 | 40 | 53 | 40 | 68 | 84 | 64x | 30/30 | 9 | cy9 |
| 14:19:18 | spirulina_high | cyano |  | 266 | 50 | 21 | 40 | 59 | 40 | 68 | 82 | 128x | 30/30 | 9 | cy9 |
| 14:19:21 | spirulina_high | uncertain | low_reflection | 2167 | 50 | 45 | 40 | 717 | 40 | 28 | 16 | 128x | 100/100 | 1 | in1 |
| 14:19:47 | spirulina_high | cyano |  | 278 | 50 | 19 | 40 | 51 | 40 | 69 | 89 | 128x | 30/30 | 9 | cy9 |
| 14:20:11 | spirulina_high | cyano |  | 267 | 50 | 20 | 40 | 44 | 40 | 69 | 88 | 128x | 30/30 | 9 | cy7 ne2 |
| 14:20:35 | spirulina_high | uncertain | near_threshold | 275 | 50 | 20 | 40 | 42 | 40 | 68 | 88 | 128x | 30/30 | 9 | ne9 |
| 14:20:59 | spirulina_high | uncertain | near_threshold | 277 | 50 | 21 | 40 | 43 | 40 | 68 | 87 | 128x | 30/30 | 9 | cy1 ne8 |
| 14:21:23 | spirulina_high | uncertain | near_threshold | 276 | 50 | 21 | 40 | 43 | 40 | 68 | 88 | 128x | 30/30 | 9 | cy2 ne7 |
| 14:21:47 | spirulina_high | uncertain | near_threshold | 277 | 50 | 21 | 40 | 43 | 40 | 68 | 87 | 128x | 30/30 | 9 | cy2 ne7 |
| 14:22:11 | spirulina_high | uncertain | near_threshold | 285 | 50 | 21 | 40 | 43 | 40 | 68 | 87 | 128x | 30/30 | 9 | cy2 ne7 |
| 14:22:35 | spirulina_high | cyano |  | 289 | 50 | 21 | 40 | 45 | 40 | 68 | 86 | 128x | 30/30 | 9 | cy7 ne2 |
| 14:23:00 | spirulina_high | uncertain | inconsistent | 291 | 50 | 23 | 40 | 46 | 40 | 67 | 84 | 128x | 30/30 | 9 | cy6 ne3 |
| 14:23:24 | spirulina_high | cyano |  | 294 | 50 | 17 | 40 | 48 | 40 | 65 | 82 | 128x | 30/30 | 9 | cy8 ne1 |
| 14:23:48 | spirulina_high | cyano |  | 301 | 50 | 23 | 40 | 48 | 40 | 64 | 81 | 128x | 30/30 | 9 | cy9 |
| 14:26:11 | spirulina_low | cyano |  | 189 | 57 | 8 | 40 | 51 | 40 | 71 | 73 | 64x | 30/30 | 9 | cy9 |
| 14:26:48 | spirulina_low | cyano |  | 189 | 57 | 7 | 40 | 51 | 40 | 72 | 73 | 64x | 30/30 | 9 | cy9 |
| 14:27:20 | spirulina_low | cyano |  | 211 | 50 | 4 | 40 | 56 | 40 | 68 | 72 | 128x | 30/30 | 9 | cy9 |
| 14:27:44 | spirulina_low | cyano |  | 215 | 50 | 5 | 40 | 59 | 40 | 67 | 71 | 128x | 30/30 | 9 | cy9 |
| 14:28:08 | spirulina_low | cyano |  | 205 | 50 | 6 | 40 | 58 | 40 | 67 | 71 | 128x | 30/30 | 9 | cy9 |
| 14:28:32 | spirulina_low | cyano |  | 208 | 50 | 5 | 40 | 58 | 40 | 67 | 73 | 128x | 30/30 | 9 | cy9 |
| 14:28:56 | spirulina_low | cyano |  | 208 | 50 | 7 | 40 | 57 | 40 | 63 | 73 | 128x | 30/30 | 9 | cy9 |
| 14:29:20 | spirulina_low | cyano |  | 210 | 50 | 6 | 40 | 58 | 40 | 64 | 72 | 128x | 30/30 | 9 | cy9 |
| 14:29:44 | spirulina_low | cyano |  | 210 | 50 | 5 | 40 | 59 | 40 | 64 | 72 | 128x | 30/30 | 9 | cy9 |
| 14:30:08 | spirulina_low | cyano |  | 207 | 50 | 6 | 40 | 59 | 40 | 64 | 71 | 128x | 30/30 | 9 | cy9 |
| 14:30:32 | spirulina_low | cyano |  | 211 | 50 | 4 | 40 | 59 | 40 | 62 | 72 | 128x | 30/30 | 9 | cy9 |
| 14:30:57 | spirulina_low | cyano |  | 216 | 50 | 7 | 40 | 61 | 40 | 63 | 71 | 128x | 30/30 | 9 | cy9 |
| 14:31:21 | spirulina_low | cyano |  | 212 | 50 | 6 | 40 | 60 | 40 | 61 | 72 | 128x | 30/30 | 9 | cy9 |
| 14:31:45 | spirulina_low | cyano |  | 202 | 50 | 3 | 40 | 61 | 40 | 63 | 72 | 128x | 30/30 | 9 | cy9 |
| 14:32:09 | spirulina_low | cyano |  | 206 | 50 | 7 | 40 | 61 | 40 | 63 | 71 | 128x | 30/30 | 9 | cy9 |
| 14:42:02 | clean | clear |  | -2 | 50 | -4 | 40 | 8 | 40 | 97 | 94 | 64x | 50/50 | 1 | cl1 |
| 14:42:09 | clean | clear |  | 2 | 50 | 0 | 40 | 7 | 40 | 97 | 95 | 64x | 100/100 | 1 | cl1 |
| 14:42:15 | clean | clear |  | 2 | 50 | -1 | 40 | 7 | 40 | 97 | 95 | 128x | 100/100 | 1 | cl1 |
| 14:42:20 | clean | clear |  | 2 | 50 | 0 | 40 | 7 | 40 | 97 | 95 | 128x | 100/100 | 1 | cl1 |
| 14:42:25 | clean | clear |  | 2 | 50 | -1 | 40 | 7 | 40 | 97 | 95 | 128x | 100/100 | 1 | cl1 |
| 14:42:51 | clean | clear |  | 0 | 50 | 1 | 40 | 7 | 40 | 105 | 100 | 128x | 30/30 | 9 | cl7 pc2 |
| 14:42:54 | clean | clear |  | 2 | 50 | -1 | 40 | 6 | 40 | 104 | 100 | 128x | 100/100 | 1 | cl1 |
| 14:42:59 | clean | clear |  | 2 | 50 | -1 | 40 | 5 | 40 | 104 | 100 | 128x | 100/100 | 1 | cl1 |
| 14:43:25 | clean | uncertain | pc_only | 12 | 50 | -6 | 40 | 118 | 40 | 41 | 26 | 128x | 30/30 | 9 | pc9 |
| 14:43:28 | clean | clear |  | 0 | 50 | 8 | 40 | 9 | 40 | 103 | 109 | 128x | 100/100 | 1 | cl1 |
| 14:43:33 | clean | clear |  | 1 | 50 | -1 | 40 | 8 | 40 | 107 | 103 | 128x | 100/100 | 1 | cl1 |
| 14:43:43 | clean | uncertain | low_reflection | 2 | 50 | 13 | 40 | 188 | 40 | 43 | 22 | 128x | 100/100 | 1 | in1 |
| 14:43:50 | clean | uncertain | low_reflection | 4 | 50 | 22 | 40 | 151 | 40 | 36 | 24 | 128x | 100/100 | 1 | in1 |
| 14:43:59 | clean | clear |  | 1 | 50 | -2 | 40 | 11 | 40 | 108 | 108 | 128x | 100/100 | 1 | cl1 |
| 14:44:15 | clean | clear |  | 1 | 50 | -2 | 40 | 11 | 40 | 106 | 104 | 128x | 100/100 | 1 | cl1 |

**Mean dark-subtracted spectra** (`diff = lit − dark`, counts) per sample label and setting, all runs. Under blue the LED's own light is F2/F3 and chlorophyll fluorescence is F8; under amber the LED is F5/F6, phycocyanin F7 and chlorophyll F8.

| Label | Gain | Duty b/a | Runs | diff_blue F1…NIR | diff_amber F1…NIR | F8/F3 blue | F8/F6 amber | F7/F6 amber |
|---|---|---|---|---|---|---|---|---|
| clean | 0.5x | 10/10 | 5 | 0 1 1 0 0 0 0 0 1 0 | 0 0 0 0 1 1 0 0 1 0 | 0.000 | 0.000 | 0.000 |
| clean | 0.5x | 20/20 | 5 | 0 1 2 0 0 0 0 0 2 0 | 0 0 0 0 1 3 0 0 1 0 | 0.000 | 0.000 | 0.000 |
| clean | 0.5x | 30/30 | 5 | 0 2 3 0 0 0 0 0 3 0 | 0 0 0 0 2 4 0 0 2 0 | 0.000 | 0.000 | 0.000 |
| clean | 0.5x | 40/40 | 5 | 0 3 3 0 0 0 0 0 4 0 | 0 0 0 0 2 5 0 0 2 0 | 0.000 | 0.000 | 0.000 |
| clean | 0.5x | 50/50 | 5 | 0 4 4 0 0 0 0 0 5 0 | 0 0 0 0 3 6 0 0 3 0 | 0.000 | 0.000 | 0.000 |
| clean | 0.5x | 60/60 | 5 | 0 4 5 0 0 0 0 0 6 0 | 0 0 0 0 3 7 0 0 3 0 | 0.000 | 0.000 | 0.000 |
| clean | 0.5x | 70/70 | 5 | 0 5 6 1 0 0 0 0 7 0 | 0 0 0 0 4 8 1 0 4 0 | 0.000 | 0.000 | 0.125 |
| clean | 0.5x | 80/80 | 5 | 0 6 7 1 0 0 0 0 8 0 | 0 0 0 0 4 10 1 0 4 0 | 0.000 | 0.000 | 0.100 |
| clean | 0.5x | 90/90 | 5 | 0 6 7 1 0 0 0 0 9 0 | 0 0 0 0 4 11 1 0 4 0 | 0.000 | 0.000 | 0.091 |
| clean | 0.5x | 100/100 | 5 | 0 7 8 1 0 0 0 1 10 0 | 0 0 0 0 5 12 1 0 5 0 | 0.125 | 0.000 | 0.083 |
| clean | 128x | 10/10 | 5 | 8 181 207 17 8 6 10 12 251 4 | 5 4 10 5 131 315 19 6 131 10 | 0.058 | 0.019 | 0.060 |
| clean | 128x | 20/20 | 5 | 16 350 400 33 15 12 19 23 484 9 | 10 8 19 9 254 610 38 11 254 19 | 0.058 | 0.018 | 0.062 |
| clean | 128x | 30/30 | 9 | 21 437 508 42 19 15 25 29 624 12 | 12 10 23 12 307 778 60 14 315 24 | 0.057 | 0.018 | 0.077 |
| clean | 128x | 40/40 | 5 | 31 688 788 65 29 23 38 45 954 19 | 19 16 38 17 496 1195 74 22 498 38 | 0.057 | 0.018 | 0.062 |
| clean | 128x | 50/50 | 9 | 36 803 942 76 35 27 45 55 1129 22 | 22 19 43 23 555 1442 122 26 562 43 | 0.058 | 0.018 | 0.085 |
| clean | 128x | 60/60 | 5 | 46 1023 1175 96 44 34 57 67 1422 28 | 28 24 56 26 731 1768 110 33 736 56 | 0.057 | 0.019 | 0.062 |
| clean | 128x | 70/70 | 9 | 53 1207 1394 111 48 38 62 75 1562 31 | 30 25 57 31 760 1981 169 35 785 60 | 0.054 | 0.018 | 0.085 |
| clean | 128x | 80/80 | 5 | 62 1355 1563 129 58 45 76 90 1889 38 | 36 32 74 34 966 2354 147 43 973 74 | 0.058 | 0.018 | 0.062 |
| clean | 128x | 90/90 | 5 | 70 1525 1760 145 65 51 85 101 2127 43 | 41 36 83 38 1076 2630 166 48 1087 83 | 0.057 | 0.018 | 0.063 |
| clean | 128x | 100/100 | 22 | 68 1441 1710 142 63 49 82 96 2050 41 | 38 32 73 38 969 2534 211 46 1020 80 | 0.056 | 0.018 | 0.083 |
| clean | 16x | 10/10 | 5 | 1 24 27 3 1 1 2 2 33 1 | 1 1 2 1 17 41 3 1 17 2 | 0.074 | 0.024 | 0.073 |
| clean | 16x | 20/20 | 5 | 2 46 52 5 2 2 3 3 63 2 | 2 2 3 1 33 78 5 2 33 3 | 0.058 | 0.026 | 0.064 |
| clean | 16x | 30/30 | 5 | 3 67 77 7 3 3 4 5 93 2 | 2 2 4 2 48 116 8 3 49 4 | 0.065 | 0.026 | 0.069 |
| clean | 16x | 40/40 | 5 | 4 89 102 9 3 3 5 6 124 2 | 3 3 5 3 64 154 10 3 65 5 | 0.059 | 0.019 | 0.065 |
| clean | 16x | 50/50 | 5 | 5 110 128 11 5 4 7 8 154 3 | 3 3 6 2 79 191 12 4 80 7 | 0.062 | 0.021 | 0.063 |
| clean | 16x | 60/60 | 5 | 6 132 152 13 6 5 8 9 184 4 | 4 4 8 4 94 228 15 5 95 8 | 0.059 | 0.022 | 0.066 |
| clean | 16x | 70/70 | 5 | 7 153 177 15 7 6 9 11 215 5 | 4 4 9 4 109 265 17 5 111 9 | 0.062 | 0.019 | 0.064 |
| clean | 16x | 80/80 | 5 | 8 175 203 17 8 6 10 12 245 5 | 5 5 10 5 124 301 19 6 126 10 | 0.059 | 0.020 | 0.063 |
| clean | 16x | 90/90 | 5 | 9 196 228 19 9 7 11 13 275 6 | 6 5 11 5 138 336 22 7 140 11 | 0.057 | 0.021 | 0.065 |
| clean | 16x | 100/100 | 5 | 10 216 251 21 10 8 13 15 303 7 | 6 5 12 6 151 371 24 7 154 12 | 0.060 | 0.019 | 0.065 |
| clean | 1x | 10/10 | 5 | 0 2 1 0 0 1 0 0 2 1 | 0 1 0 0 1 3 0 0 1 1 | 0.000 | 0.000 | 0.000 |
| clean | 1x | 20/20 | 5 | 0 3 3 0 0 1 0 0 4 1 | 0 1 0 0 2 5 0 0 2 0 | 0.000 | 0.000 | 0.000 |
| clean | 1x | 30/30 | 5 | 0 5 5 0 0 1 0 0 6 0 | 0 1 0 0 3 8 0 0 3 1 | 0.000 | 0.000 | 0.000 |
| clean | 1x | 40/40 | 5 | 0 6 6 0 0 1 0 0 8 1 | 0 1 0 0 4 10 0 0 4 0 | 0.000 | 0.000 | 0.000 |
| clean | 1x | 50/50 | 5 | 0 8 8 0 0 1 0 0 9 1 | 0 1 0 0 5 13 0 0 5 0 | 0.000 | 0.000 | 0.000 |
| clean | 1x | 60/60 | 5 | 0 9 9 0 0 1 0 0 11 0 | 0 1 0 0 6 15 0 0 6 0 | 0.000 | 0.000 | 0.000 |
| clean | 1x | 70/70 | 5 | 0 10 11 1 0 1 0 0 13 1 | 0 1 0 0 7 17 1 0 7 0 | 0.000 | 0.000 | 0.059 |
| clean | 1x | 80/80 | 5 | 0 12 13 1 0 1 0 0 15 1 | 0 1 0 0 7 19 1 0 7 0 | 0.000 | 0.000 | 0.053 |
| clean | 1x | 90/90 | 5 | 0 13 14 1 0 1 0 0 17 0 | 0 1 0 0 8 21 1 0 8 1 | 0.000 | 0.000 | 0.048 |
| clean | 1x | 100/100 | 5 | 0 14 16 1 0 1 0 1 19 0 | 0 1 0 0 9 23 1 0 9 0 | 0.062 | 0.000 | 0.043 |
| clean | 256x | 10/10 | 5 | 16 360 409 34 15 12 20 23 494 9 | 10 8 19 9 260 626 38 12 259 19 | 0.056 | 0.019 | 0.061 |
| clean | 256x | 20/20 | 5 | 31 692 787 65 29 23 38 45 951 19 | 19 17 38 17 499 1204 74 22 498 38 | 0.057 | 0.018 | 0.061 |
| clean | 256x | 30/30 | 5 | 46 1027 1167 95 43 34 56 67 1414 28 | 28 25 56 26 737 1777 109 33 739 56 | 0.057 | 0.019 | 0.061 |
| clean | 256x | 40/40 | 5 | 62 1363 1549 127 57 45 75 89 1880 37 | 36 32 74 34 982 2369 146 44 983 76 | 0.057 | 0.019 | 0.062 |
| clean | 256x | 50/50 | 5 | 77 1694 1929 159 71 56 93 111 2340 48 | 46 40 92 43 1215 2941 182 54 1220 94 | 0.058 | 0.018 | 0.062 |
| clean | 256x | 60/60 | 5 | 92 2022 2304 190 85 68 111 133 2798 57 | 54 49 110 50 1448 3515 217 65 1455 112 | 0.058 | 0.018 | 0.062 |
| clean | 256x | 70/70 | 5 | 107 2358 2691 221 100 79 130 155 3259 66 | 63 56 128 59 1679 4086 254 75 1688 131 | 0.058 | 0.018 | 0.062 |
| clean | 256x | 80/80 | 5 | 122 2685 3069 253 114 90 149 177 3718 76 | 72 64 145 66 1901 4639 288 85 1918 149 | 0.058 | 0.018 | 0.062 |
| clean | 256x | 90/90 | 5 | 137 3016 3452 285 128 101 167 198 4180 85 | 80 71 163 75 2124 5199 325 95 2147 166 | 0.057 | 0.018 | 0.063 |
| clean | 256x | 100/100 | 5 | 151 3325 3812 315 141 111 184 219 4616 94 | 88 78 179 82 2331 5725 359 104 2360 182 | 0.057 | 0.018 | 0.063 |
| clean | 2x | 10/10 | 5 | 0 3 3 0 0 1 0 0 4 1 | 0 1 0 0 2 6 0 0 2 0 | 0.000 | 0.000 | 0.000 |
| clean | 2x | 20/20 | 5 | 0 6 6 0 0 1 0 0 8 1 | 0 0 0 0 4 10 0 0 4 0 | 0.000 | 0.000 | 0.000 |
| clean | 2x | 30/30 | 5 | 0 8 10 0 0 1 0 0 12 1 | 0 1 0 0 6 15 1 0 6 0 | 0.000 | 0.000 | 0.067 |
| clean | 2x | 40/40 | 5 | 0 12 13 1 0 1 0 0 16 0 | 0 1 0 0 8 19 1 0 8 0 | 0.000 | 0.000 | 0.053 |
| clean | 2x | 50/50 | 5 | 0 15 16 1 0 1 0 1 19 0 | 0 1 0 0 10 25 1 0 10 0 | 0.062 | 0.000 | 0.040 |
| clean | 2x | 60/60 | 5 | 0 17 19 1 0 1 1 1 23 1 | 0 1 1 0 12 29 1 0 12 1 | 0.053 | 0.000 | 0.034 |
| clean | 2x | 70/70 | 5 | 1 20 23 2 1 1 1 1 27 0 | 0 1 1 0 14 34 2 0 14 1 | 0.043 | 0.000 | 0.059 |
| clean | 2x | 80/80 | 5 | 1 22 26 2 1 1 1 1 31 0 | 0 1 1 0 16 38 2 0 16 1 | 0.038 | 0.000 | 0.053 |
| clean | 2x | 90/90 | 5 | 1 26 29 2 1 1 1 1 35 0 | 0 1 1 0 17 43 2 0 18 1 | 0.034 | 0.000 | 0.047 |
| clean | 2x | 100/100 | 5 | 1 28 32 2 1 0 1 2 39 0 | 0 0 1 0 19 47 3 1 19 1 | 0.062 | 0.021 | 0.064 |
| clean | 32x | 10/10 | 5 | 2 46 53 5 2 2 3 3 65 1 | 2 1 3 1 34 81 5 2 34 3 | 0.057 | 0.025 | 0.062 |
| clean | 32x | 20/20 | 5 | 4 89 102 8 4 3 5 6 125 3 | 3 2 5 2 65 155 10 3 65 5 | 0.059 | 0.019 | 0.065 |
| clean | 32x | 30/30 | 5 | 6 132 152 13 6 5 8 9 184 4 | 4 3 8 4 96 230 15 5 97 8 | 0.059 | 0.022 | 0.065 |
| clean | 32x | 40/40 | 5 | 8 176 202 17 8 6 10 12 246 5 | 5 4 10 5 126 304 19 6 128 10 | 0.059 | 0.020 | 0.062 |
| clean | 32x | 50/50 | 5 | 10 218 251 21 10 8 12 15 305 6 | 6 5 12 6 157 377 24 7 159 12 | 0.060 | 0.019 | 0.064 |
| clean | 32x | 60/60 | 5 | 12 261 301 25 11 9 14 17 365 7 | 7 6 15 7 186 451 29 9 189 15 | 0.056 | 0.020 | 0.064 |
| clean | 32x | 70/70 | 5 | 14 304 351 29 13 10 17 20 426 9 | 8 7 17 8 216 525 33 10 219 17 | 0.057 | 0.019 | 0.063 |
| clean | 32x | 80/80 | 5 | 16 347 401 33 15 12 20 23 485 10 | 10 8 19 9 245 596 38 11 249 19 | 0.057 | 0.018 | 0.064 |
| clean | 32x | 90/90 | 5 | 18 389 450 37 17 13 22 26 545 11 | 11 9 21 10 274 668 43 13 279 22 | 0.058 | 0.019 | 0.064 |
| clean | 32x | 100/100 | 5 | 20 429 498 41 19 15 24 29 602 12 | 12 10 24 11 301 735 47 14 307 24 | 0.058 | 0.019 | 0.064 |
| clean | 4x | 10/10 | 5 | 0 6 7 0 0 0 0 0 8 0 | 0 0 0 0 4 10 0 0 4 0 | 0.000 | 0.000 | 0.000 |
| clean | 4x | 20/20 | 5 | 0 11 13 1 0 0 0 1 16 0 | 0 0 0 0 8 20 1 0 8 0 | 0.077 | 0.000 | 0.050 |
| clean | 4x | 30/30 | 5 | 1 17 20 1 1 0 1 1 24 0 | 0 0 1 0 12 29 2 0 12 1 | 0.050 | 0.000 | 0.069 |
| clean | 4x | 40/40 | 5 | 1 23 26 2 1 0 1 1 32 0 | 0 0 1 0 16 39 2 1 16 1 | 0.038 | 0.026 | 0.051 |
| clean | 4x | 50/50 | 5 | 1 28 33 3 1 1 1 2 40 0 | 1 0 1 1 20 49 3 1 20 1 | 0.061 | 0.020 | 0.061 |
| clean | 4x | 60/60 | 5 | 1 34 39 3 1 1 2 2 47 1 | 1 0 2 1 24 58 3 1 24 1 | 0.051 | 0.017 | 0.052 |
| clean | 4x | 70/70 | 5 | 2 40 46 4 2 1 2 2 55 1 | 1 0 2 1 28 68 4 1 28 2 | 0.043 | 0.015 | 0.059 |
| clean | 4x | 80/80 | 5 | 2 45 52 4 2 1 2 3 63 1 | 1 1 2 1 32 77 5 1 32 2 | 0.058 | 0.013 | 0.065 |
| clean | 4x | 90/90 | 5 | 2 51 59 5 2 1 3 3 71 1 | 1 1 3 1 35 86 5 1 36 2 | 0.051 | 0.012 | 0.058 |
| clean | 4x | 100/100 | 5 | 2 56 66 5 2 1 3 4 79 1 | 1 1 3 1 39 96 6 2 40 3 | 0.061 | 0.021 | 0.062 |
| clean | 512x | 10/10 | 5 | 31 704 788 65 30 23 38 45 957 17 | 19 17 38 18 506 1228 74 22 502 37 | 0.057 | 0.018 | 0.060 |
| clean | 512x | 20/20 | 5 | 60 1358 1521 125 56 44 73 88 1846 36 | 36 32 73 34 976 2365 143 43 969 74 | 0.058 | 0.018 | 0.060 |
| clean | 512x | 30/30 | 5 | 90 2010 2251 186 84 67 110 131 2733 54 | 54 48 108 50 1443 3502 213 64 1435 110 | 0.058 | 0.018 | 0.061 |
| clean | 512x | 40/40 | 5 | 120 2668 2992 248 112 89 146 174 3634 73 | 72 64 144 67 1906 4636 283 85 1898 147 | 0.058 | 0.018 | 0.061 |
| clean | 512x | 50/50 | 5 | 149 3319 3724 309 140 112 182 217 4521 92 | 89 79 179 83 2362 5755 351 106 2352 184 | 0.058 | 0.018 | 0.061 |
| clean | 512x | 60/60 | 5 | 178 3969 4458 371 166 132 216 259 5404 110 | 106 95 213 98 2813 6866 420 126 2806 218 | 0.058 | 0.018 | 0.061 |
| clean | 512x | 70/70 | 5 | 208 4624 5205 432 195 155 253 301 6307 128 | 124 110 248 115 3260 7981 490 146 3259 254 | 0.058 | 0.018 | 0.061 |
| clean | 512x | 80/80 | 5 | 239 5268 5940 494 222 177 289 345 7195 148 | 141 126 282 130 3703 9084 560 166 3709 289 | 0.058 | 0.018 | 0.062 |
| clean | 512x | 90/90 | 5 | 268 5916 6677 557 250 199 325 389 8086 165 | 158 141 317 146 4139 10199 631 186 4144 324 | 0.058 | 0.018 | 0.062 |
| clean | 512x | 100/100 | 5 | 296 6526 7383 615 276 219 358 428 8915 181 | 172 153 347 159 4531 11206 695 203 4546 353 | 0.058 | 0.018 | 0.062 |
| clean | 64x | 10/10 | 5 | 4 92 105 9 4 3 5 6 128 2 | 2 2 5 2 67 160 10 3 67 5 | 0.057 | 0.019 | 0.062 |
| clean | 64x | 20/20 | 5 | 8 178 203 17 7 6 10 11 247 5 | 5 4 10 4 129 309 19 6 129 10 | 0.054 | 0.019 | 0.061 |
| clean | 64x | 30/30 | 5 | 12 263 301 24 11 9 15 17 366 7 | 7 6 14 7 190 456 29 9 191 15 | 0.056 | 0.020 | 0.064 |
| clean | 64x | 40/40 | 5 | 16 348 399 33 15 12 19 23 486 10 | 9 8 19 9 250 604 37 11 253 19 | 0.058 | 0.018 | 0.061 |
| clean | 64x | 50/50 | 6 | 20 432 496 41 18 14 24 28 603 12 | 12 10 24 11 306 741 47 14 311 24 | 0.056 | 0.019 | 0.063 |
| clean | 64x | 60/60 | 5 | 24 518 597 49 22 17 29 34 724 15 | 14 12 28 13 370 896 56 17 375 29 | 0.057 | 0.019 | 0.062 |
| clean | 64x | 70/70 | 5 | 28 604 697 57 26 20 34 40 843 17 | 16 14 33 15 429 1041 65 19 434 33 | 0.057 | 0.018 | 0.062 |
| clean | 64x | 80/80 | 5 | 32 687 793 65 29 23 38 45 962 19 | 19 16 37 17 487 1185 75 22 495 38 | 0.057 | 0.019 | 0.063 |
| clean | 64x | 90/90 | 5 | 35 771 891 73 33 26 43 51 1081 22 | 21 18 42 19 543 1324 84 24 554 43 | 0.057 | 0.018 | 0.063 |
| clean | 64x | 100/100 | 13 | 39 846 966 79 36 28 47 56 1163 23 | 23 20 47 21 612 1476 93 27 596 46 | 0.058 | 0.018 | 0.063 |
| clean | 8x | 10/10 | 5 | 1 12 14 1 1 0 1 1 16 0 | 0 0 1 0 8 20 1 0 8 1 | 0.071 | 0.000 | 0.050 |
| clean | 8x | 20/20 | 5 | 1 23 26 2 1 1 1 1 32 1 | 1 1 1 1 16 39 2 1 16 1 | 0.038 | 0.026 | 0.051 |
| clean | 8x | 30/30 | 5 | 2 34 39 3 1 1 2 2 47 1 | 1 1 2 1 24 58 4 1 24 2 | 0.051 | 0.017 | 0.069 |
| clean | 8x | 40/40 | 5 | 2 45 52 4 2 1 2 3 63 1 | 1 1 2 1 32 77 5 1 32 2 | 0.058 | 0.013 | 0.065 |
| clean | 8x | 50/50 | 5 | 3 56 64 5 2 2 3 4 78 2 | 1 1 3 1 40 96 6 2 40 3 | 0.062 | 0.021 | 0.062 |
| clean | 8x | 60/60 | 5 | 3 67 77 6 3 2 4 4 93 2 | 2 2 4 2 47 114 7 2 48 4 | 0.052 | 0.018 | 0.061 |
| clean | 8x | 70/70 | 5 | 4 78 90 7 3 3 4 5 108 2 | 2 2 4 2 55 133 8 2 56 4 | 0.056 | 0.015 | 0.060 |
| clean | 8x | 80/80 | 5 | 4 88 102 8 4 3 5 6 124 2 | 2 2 5 2 62 151 10 3 63 5 | 0.059 | 0.020 | 0.066 |
| clean | 8x | 90/90 | 5 | 4 99 115 9 4 3 6 7 139 3 | 3 2 5 2 69 169 11 3 71 5 | 0.061 | 0.018 | 0.065 |
| clean | 8x | 100/100 | 5 | 5 110 127 10 5 4 6 7 153 3 | 3 2 6 3 76 187 12 3 78 6 | 0.055 | 0.016 | 0.064 |
| spirulina_high | 128x | 30/30 | 26 | 15 400 409 32 15 12 22 28 548 10 | 14 13 27 14 352 782 71 56 408 32 | 0.068 | 0.072 | 0.091 |
| spirulina_high | 128x | 50/50 | 26 | 25 662 679 53 25 20 37 47 908 17 | 23 21 45 22 580 1290 117 93 674 54 | 0.069 | 0.072 | 0.091 |
| spirulina_high | 128x | 70/70 | 26 | 35 921 947 74 35 27 51 66 1265 24 | 32 29 62 31 802 1793 163 129 937 74 | 0.070 | 0.072 | 0.091 |
| spirulina_high | 128x | 100/100 | 40 | 49 1282 1328 104 50 39 72 92 1778 34 | 45 40 86 43 1102 2479 232 183 1296 103 | 0.069 | 0.074 | 0.094 |
| spirulina_high | 64x | 30/30 | 6 | 9 216 222 18 9 7 12 16 302 6 | 7 7 14 7 180 394 36 27 208 17 | 0.072 | 0.069 | 0.091 |
| spirulina_high | 64x | 50/50 | 6 | 15 355 367 30 14 11 20 26 498 10 | 12 10 23 11 296 650 59 45 342 28 | 0.071 | 0.069 | 0.091 |
| spirulina_high | 64x | 70/70 | 6 | 20 494 512 42 20 15 28 35 694 14 | 16 15 32 16 408 898 81 62 472 38 | 0.068 | 0.069 | 0.090 |
| spirulina_high | 64x | 100/100 | 9 | 29 694 722 59 28 22 40 50 976 20 | 23 21 45 22 573 1265 116 88 666 54 | 0.069 | 0.070 | 0.092 |
| spirulina_low | 128x | 30/30 | 28 | 13 330 390 31 14 10 19 24 473 8 | 11 10 22 10 271 654 65 38 293 23 | 0.062 | 0.058 | 0.099 |
| spirulina_low | 128x | 50/50 | 28 | 21 546 646 51 23 17 32 40 783 14 | 18 16 36 17 445 1078 108 63 483 38 | 0.062 | 0.058 | 0.100 |
| spirulina_low | 128x | 70/70 | 28 | 29 760 901 70 32 24 44 55 1092 20 | 25 23 50 24 619 1505 150 88 674 53 | 0.061 | 0.058 | 0.100 |
| spirulina_low | 128x | 100/100 | 42 | 42 1080 1282 101 45 34 62 78 1551 28 | 35 32 70 34 869 2121 213 123 948 75 | 0.061 | 0.058 | 0.100 |
| spirulina_low | 64x | 30/30 | 8 | 8 199 235 19 9 7 12 14 285 6 | 6 6 11 6 143 348 35 20 157 12 | 0.060 | 0.057 | 0.101 |
| spirulina_low | 64x | 50/50 | 8 | 14 329 389 31 14 11 19 24 474 9 | 10 9 19 10 234 573 58 34 258 21 | 0.062 | 0.059 | 0.101 |
| spirulina_low | 64x | 70/70 | 8 | 19 458 542 43 20 15 27 33 662 13 | 14 12 26 13 326 800 82 48 361 30 | 0.061 | 0.060 | 0.102 |
| spirulina_low | 64x | 100/100 | 12 | 27 647 770 62 28 21 38 47 930 18 | 19 17 37 18 459 1136 116 67 507 42 | 0.061 | 0.059 | 0.102 |

### Session `log_261126_220820.txt`

- Started 2026-11-26 22:08:20, GUI protocol 5; firmware `sensor-test 0.6.0`, bench protocol 5; board `d1_mini`.
- Messages from the device: `calpt` 1540, `state` 1410, `reading` 1337, `test` 334, `detect` 334, `cal` 14, `hello` 7.
- Commands sent: 80 (`o` ×16, `t` ×10, `b` ×9, `v` ×7, `k` ×7, `a` ×7, `s` ×6, `pb100` ×5, `pa100` ×5, `T` ×3, `x` ×3, `G` ×2).

**Timeline (connection events, sample labels set by the user, notes):**

| PC time | Label column | Kind | Text |
|---|---|---|---|
| 22:08:21 | unlabelled | INFO | console started |
| 22:08:23 | unlabelled | INFO | connected to COM9 |
| 22:08:35 | clean | LABEL | clean |
| 22:08:43 | clean | NOTE | old clean water |
| 22:08:59 | clean | INFO | connection closed: disconnected |
| 22:11:33 | clean | INFO | connected to COM9 |
| 22:11:45 | clean | INFO | connection closed: disconnected |
| 22:15:20 | clean | INFO | connection closed: could not open COM9: could not open port 'COM9': FileNotFoundError(2, 'The system cannot find the file specified.', None, 2) |
| 22:15:22 | clean | INFO | connection closed: could not open COM9: could not open port 'COM9': FileNotFoundError(2, 'The system cannot find the file specified.', None, 2) |
| 22:15:26 | clean | INFO | connected to COM6 |
| 22:15:36 | clean | INFO | connection closed: connection lost: GetOverlappedResult failed (PermissionError(13, 'Access is denied.', None, 5)) |
| 22:16:39 | clean | INFO | connected to COM9 |
| 22:17:01 | chlorella_high | LABEL | chlorella_high |
| 22:17:18 | chlorella_high | NOTE | it stayed put for a bit. The algea seems to deposit |
| 22:18:24 | chlorella_high | NOTE | that's the correct thing. This is good |
| 22:26:03 | chlorella_high | INFO | connection closed: connection lost: GetOverlappedResult failed (PermissionError(13, 'Access is denied.', None, 5)) |
| 22:26:39 | chlorella_high | INFO | connected to COM9 |
| 22:26:49 | chlorella_low | LABEL | chlorella_low |
| 22:27:18 | chlorella_low | NOTE | changed the sensor to clean water but didn't wash, water is not contaminated |
| 22:36:59 | chlorella_low | INFO | connection closed: disconnected |
| 22:50:06 | chlorella_low | INFO | connected to COM9 |
| 22:50:17 | clean | LABEL | clean |
| 22:50:41 | clean | INFO | connection closed: connection lost: GetOverlappedResult failed (PermissionError(13, 'Access is denied.', None, 5)) |
| 22:52:10 | clean | INFO | connected to COM9 |
| 22:52:25 | clean | NOTE | I added milk |
| 22:58:43 | clean | INFO | connection closed: disconnected |
| 22:58:56 | clean | INFO | log closed |

**Calibration summaries (`cal`, each distinct one once).** Grid letters per gain row (0.5x … 512x) and LED duty 10 … 100 %: `o` ok, `w` weak, `s` saturated, `u` unstable, `a` ambient light, `-` not measured.

- 22:08:26 · src `stored` · ok True · Calibration passed: 154 of 220 points usable · usable blue 74 / amber 80 · runs 5 · reason ``

```
gain    blue (10..100 %)   amber (10..100 %)
  0.5x  wwwwwwwwww           wwwwwwwwww
    1x  wwwwwwwwww           wwwwwwwwww
    2x  wwwwwwwwwo           wwwwwwoooo
    4x  wwwwoooooo           wwwooooooo
    8x  wwoooooooo           wooooooooo
   16x  wooooooooo           oooooooooo
   32x  oooooooooo           oooooooooo
   64x  oooooooooo           oooooooooo
  128x  oooooooooo           oooooooooo
  256x  oooooooooo           oooooooooo
  512x  oooooooooo           oooooooooo
```


**Detection results per sample label** (the firmware's final answer per test; signals in percent rise over clean water for protocol 5/6, counts for protocol 4):

| Sample label | Tests | Runs | Final answers | `chl_amber` (all runs) | `chl_blue` (all runs) | `pc_amber` (all runs) | Runs with `chl_amber` ≥ 100 % and ≥ its threshold * |
|---|---|---|---|---|---|---|---|
| clean | 49 | 49 | clear 49 | -3 … 2 (median 1, n=49) | -3 … 20 (median 19, n=49) | -30 … 11 (median -29, n=49) | 0 / 49 |
| chlorella_high | 19 | 171 | algae 19 | 32 … 51 (median 41, n=171) | 72 … 93 (median 77, n=171) | -7 … -1 (median -3, n=171) | 0 / 171 |
| chlorella_low | 114 | 114 | clear 114 | 14 … 21 (median 17, n=114) | 29 … 36 (median 31, n=114) | 8 … 13 (median 10, n=114) | 0 / 114 |

\* Offline count for this report, not the firmware's output: how many runs would pass the final rule's cyanobacteria threshold (protocol 6: `chl_amber` ≥ max(100 %, noise threshold)). The answers in the table are what this firmware version decided at the time.

**Every final answer in this session** (time, label, answer, reason, the last run's signals and settings, number of runs, votes of all runs):

| Time | Label | State | Reason | chl_amber | chl_amber_min | chl_blue | chl_blue_min | pc_amber | pc_amber_min | refl_blue | refl_amber | Gain | Duty b/a | Runs | Votes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 22:08:46 | clean | clear |  | 1 | 50 | -3 | 40 | 11 | 40 | 78 | 84 | 64x | 50/50 | 1 | cl1 |
| 22:08:54 | clean | clear |  | 0 | 50 | 0 | 40 | 10 | 40 | 78 | 85 | 64x | 100/100 | 1 | cl1 |
| 22:17:45 | chlorella_high | algae |  | 36 | 57 | 89 | 40 | -7 | 40 | 65 | 82 | 64x | 30/30 | 9 | al9 |
| 22:18:13 | chlorella_high | algae |  | 42 | 50 | 85 | 40 | -3 | 40 | 67 | 83 | 128x | 30/30 | 9 | al9 |
| 22:18:57 | chlorella_high | algae |  | 39 | 50 | 81 | 40 | -2 | 40 | 65 | 80 | 128x | 30/30 | 9 | al9 |
| 22:19:21 | chlorella_high | algae |  | 35 | 50 | 81 | 40 | -3 | 40 | 67 | 82 | 128x | 30/30 | 9 | al9 |
| 22:19:45 | chlorella_high | algae |  | 37 | 50 | 78 | 40 | -4 | 40 | 66 | 82 | 128x | 30/30 | 9 | al9 |
| 22:20:09 | chlorella_high | algae |  | 38 | 50 | 80 | 40 | -3 | 40 | 65 | 81 | 128x | 30/30 | 9 | al9 |
| 22:20:33 | chlorella_high | algae |  | 38 | 50 | 80 | 40 | -3 | 40 | 65 | 81 | 128x | 30/30 | 9 | al9 |
| 22:20:57 | chlorella_high | algae |  | 38 | 50 | 79 | 40 | -3 | 40 | 66 | 81 | 128x | 30/30 | 9 | al9 |
| 22:21:22 | chlorella_high | algae |  | 39 | 50 | 76 | 40 | -3 | 40 | 65 | 81 | 128x | 30/30 | 9 | al9 |
| 22:21:46 | chlorella_high | algae |  | 39 | 50 | 81 | 40 | -2 | 40 | 65 | 80 | 128x | 30/30 | 9 | al9 |
| 22:22:10 | chlorella_high | algae |  | 40 | 50 | 76 | 40 | -4 | 40 | 65 | 80 | 128x | 30/30 | 9 | al9 |
| 22:22:34 | chlorella_high | algae |  | 39 | 50 | 77 | 40 | -4 | 40 | 65 | 80 | 128x | 30/30 | 9 | al9 |
| 22:22:58 | chlorella_high | algae |  | 39 | 50 | 76 | 40 | -2 | 40 | 65 | 80 | 128x | 30/30 | 9 | al9 |
| 22:23:22 | chlorella_high | algae |  | 39 | 50 | 76 | 40 | -2 | 40 | 65 | 80 | 128x | 30/30 | 9 | al9 |
| 22:23:46 | chlorella_high | algae |  | 38 | 50 | 75 | 40 | -5 | 40 | 65 | 81 | 128x | 30/30 | 9 | al9 |
| 22:24:10 | chlorella_high | algae |  | 32 | 50 | 75 | 40 | -4 | 40 | 65 | 80 | 128x | 30/30 | 9 | al9 |
| 22:24:34 | chlorella_high | algae |  | 40 | 50 | 77 | 40 | -4 | 40 | 65 | 80 | 128x | 30/30 | 9 | al9 |
| 22:24:58 | chlorella_high | algae |  | 32 | 50 | 76 | 40 | -4 | 40 | 65 | 80 | 128x | 30/30 | 9 | al9 |
| 22:25:22 | chlorella_high | algae |  | 39 | 50 | 77 | 40 | -4 | 40 | 65 | 80 | 128x | 30/30 | 9 | al9 |
| 22:27:26 | chlorella_low | clear |  | 15 | 50 | 34 | 40 | 9 | 40 | 67 | 68 | 64x | 50/50 | 1 | cl1 |
| 22:27:34 | chlorella_low | clear |  | 19 | 50 | 35 | 40 | 9 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:27:41 | chlorella_low | clear |  | 20 | 50 | 35 | 40 | 9 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:27:46 | chlorella_low | clear |  | 21 | 50 | 34 | 40 | 11 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:27:51 | chlorella_low | clear |  | 18 | 50 | 36 | 40 | 9 | 40 | 68 | 69 | 64x | 100/100 | 1 | cl1 |
| 22:27:56 | chlorella_low | clear |  | 16 | 50 | 35 | 40 | 10 | 40 | 69 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:28:01 | chlorella_low | clear |  | 19 | 50 | 35 | 40 | 10 | 40 | 69 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:28:06 | chlorella_low | clear |  | 19 | 50 | 35 | 40 | 10 | 40 | 69 | 69 | 64x | 100/100 | 1 | cl1 |
| 22:28:11 | chlorella_low | clear |  | 18 | 50 | 35 | 40 | 9 | 40 | 69 | 69 | 64x | 100/100 | 1 | cl1 |
| 22:28:16 | chlorella_low | clear |  | 18 | 50 | 34 | 40 | 9 | 40 | 69 | 69 | 64x | 100/100 | 1 | cl1 |
| 22:28:21 | chlorella_low | clear |  | 18 | 50 | 35 | 40 | 9 | 40 | 69 | 69 | 64x | 100/100 | 1 | cl1 |
| 22:28:26 | chlorella_low | clear |  | 21 | 50 | 35 | 40 | 11 | 40 | 69 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:28:31 | chlorella_low | clear |  | 18 | 50 | 35 | 40 | 11 | 40 | 69 | 69 | 64x | 100/100 | 1 | cl1 |
| 22:28:36 | chlorella_low | clear |  | 17 | 50 | 34 | 40 | 8 | 40 | 69 | 70 | 64x | 100/100 | 1 | cl1 |
| 22:28:41 | chlorella_low | clear |  | 19 | 50 | 33 | 40 | 10 | 40 | 69 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:28:46 | chlorella_low | clear |  | 20 | 50 | 32 | 40 | 11 | 40 | 69 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:28:51 | chlorella_low | clear |  | 21 | 50 | 32 | 40 | 12 | 40 | 69 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:28:56 | chlorella_low | clear |  | 16 | 50 | 33 | 40 | 13 | 40 | 69 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:29:01 | chlorella_low | clear |  | 17 | 50 | 33 | 40 | 12 | 40 | 68 | 66 | 64x | 100/100 | 1 | cl1 |
| 22:29:06 | chlorella_low | clear |  | 17 | 50 | 34 | 40 | 12 | 40 | 68 | 66 | 64x | 100/100 | 1 | cl1 |
| 22:29:11 | chlorella_low | clear |  | 17 | 50 | 33 | 40 | 12 | 40 | 69 | 66 | 64x | 100/100 | 1 | cl1 |
| 22:29:16 | chlorella_low | clear |  | 21 | 50 | 33 | 40 | 12 | 40 | 69 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:29:21 | chlorella_low | clear |  | 16 | 50 | 33 | 40 | 9 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:29:26 | chlorella_low | clear |  | 16 | 50 | 33 | 40 | 10 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:29:31 | chlorella_low | clear |  | 21 | 50 | 34 | 40 | 11 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:29:36 | chlorella_low | clear |  | 21 | 50 | 33 | 40 | 10 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:29:41 | chlorella_low | clear |  | 20 | 50 | 33 | 40 | 11 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:29:46 | chlorella_low | clear |  | 20 | 50 | 33 | 40 | 11 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:29:51 | chlorella_low | clear |  | 20 | 50 | 33 | 40 | 10 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:29:56 | chlorella_low | clear |  | 19 | 50 | 33 | 40 | 10 | 40 | 69 | 69 | 64x | 100/100 | 1 | cl1 |
| 22:30:01 | chlorella_low | clear |  | 19 | 50 | 33 | 40 | 10 | 40 | 69 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:30:06 | chlorella_low | clear |  | 16 | 50 | 32 | 40 | 10 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:30:11 | chlorella_low | clear |  | 16 | 50 | 32 | 40 | 11 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:30:16 | chlorella_low | clear |  | 17 | 50 | 32 | 40 | 11 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:30:21 | chlorella_low | clear |  | 18 | 50 | 33 | 40 | 11 | 40 | 67 | 66 | 64x | 100/100 | 1 | cl1 |
| 22:30:26 | chlorella_low | clear |  | 17 | 50 | 31 | 40 | 10 | 40 | 67 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:30:31 | chlorella_low | clear |  | 17 | 50 | 32 | 40 | 10 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:30:36 | chlorella_low | clear |  | 17 | 50 | 32 | 40 | 10 | 40 | 68 | 66 | 64x | 100/100 | 1 | cl1 |
| 22:30:41 | chlorella_low | clear |  | 17 | 50 | 32 | 40 | 12 | 40 | 68 | 66 | 64x | 100/100 | 1 | cl1 |
| 22:30:46 | chlorella_low | clear |  | 17 | 50 | 31 | 40 | 12 | 40 | 68 | 66 | 64x | 100/100 | 1 | cl1 |
| 22:30:51 | chlorella_low | clear |  | 17 | 50 | 31 | 40 | 11 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:30:56 | chlorella_low | clear |  | 21 | 50 | 31 | 40 | 10 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:31:01 | chlorella_low | clear |  | 20 | 50 | 31 | 40 | 10 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:31:06 | chlorella_low | clear |  | 20 | 50 | 31 | 40 | 10 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:31:11 | chlorella_low | clear |  | 20 | 50 | 31 | 40 | 9 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:31:16 | chlorella_low | clear |  | 21 | 50 | 31 | 40 | 10 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:31:21 | chlorella_low | clear |  | 20 | 50 | 32 | 40 | 10 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:31:26 | chlorella_low | clear |  | 16 | 50 | 31 | 40 | 10 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:31:31 | chlorella_low | clear |  | 16 | 50 | 30 | 40 | 10 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:31:36 | chlorella_low | clear |  | 18 | 50 | 31 | 40 | 12 | 40 | 68 | 66 | 64x | 100/100 | 1 | cl1 |
| 22:31:41 | chlorella_low | clear |  | 18 | 50 | 32 | 40 | 12 | 40 | 68 | 66 | 64x | 100/100 | 1 | cl1 |
| 22:31:46 | chlorella_low | clear |  | 17 | 50 | 32 | 40 | 11 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:31:51 | chlorella_low | clear |  | 16 | 50 | 31 | 40 | 11 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:31:56 | chlorella_low | clear |  | 16 | 50 | 31 | 40 | 11 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:32:01 | chlorella_low | clear |  | 21 | 50 | 32 | 40 | 9 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:32:06 | chlorella_low | clear |  | 20 | 50 | 31 | 40 | 8 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:32:11 | chlorella_low | clear |  | 19 | 50 | 32 | 40 | 9 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:32:16 | chlorella_low | clear |  | 19 | 50 | 32 | 40 | 9 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:32:21 | chlorella_low | clear |  | 20 | 50 | 31 | 40 | 9 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:32:26 | chlorella_low | clear |  | 20 | 50 | 32 | 40 | 9 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:32:31 | chlorella_low | clear |  | 19 | 50 | 32 | 40 | 9 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:32:36 | chlorella_low | clear |  | 20 | 50 | 31 | 40 | 9 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:32:41 | chlorella_low | clear |  | 20 | 50 | 32 | 40 | 9 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:32:46 | chlorella_low | clear |  | 20 | 50 | 32 | 40 | 9 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:32:51 | chlorella_low | clear |  | 20 | 50 | 32 | 40 | 9 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:32:56 | chlorella_low | clear |  | 15 | 50 | 32 | 40 | 10 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:33:01 | chlorella_low | clear |  | 15 | 50 | 29 | 40 | 10 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:33:06 | chlorella_low | clear |  | 15 | 50 | 29 | 40 | 10 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:33:11 | chlorella_low | clear |  | 16 | 50 | 29 | 40 | 10 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:33:16 | chlorella_low | clear |  | 17 | 50 | 29 | 40 | 11 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:33:21 | chlorella_low | clear |  | 16 | 50 | 31 | 40 | 11 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:33:26 | chlorella_low | clear |  | 16 | 50 | 31 | 40 | 11 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:33:31 | chlorella_low | clear |  | 15 | 50 | 31 | 40 | 10 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:33:36 | chlorella_low | clear |  | 15 | 50 | 31 | 40 | 10 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:33:41 | chlorella_low | clear |  | 15 | 50 | 31 | 40 | 10 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:33:46 | chlorella_low | clear |  | 16 | 50 | 31 | 40 | 10 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:33:51 | chlorella_low | clear |  | 16 | 50 | 31 | 40 | 10 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:33:56 | chlorella_low | clear |  | 16 | 50 | 31 | 40 | 10 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:34:01 | chlorella_low | clear |  | 15 | 50 | 31 | 40 | 10 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:34:06 | chlorella_low | clear |  | 16 | 50 | 30 | 40 | 10 | 40 | 69 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:34:11 | chlorella_low | clear |  | 16 | 50 | 30 | 40 | 10 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:34:16 | chlorella_low | clear |  | 15 | 50 | 30 | 40 | 10 | 40 | 68 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:34:21 | chlorella_low | clear |  | 15 | 50 | 30 | 40 | 10 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:34:26 | chlorella_low | clear |  | 15 | 50 | 30 | 40 | 10 | 40 | 69 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:34:31 | chlorella_low | clear |  | 15 | 50 | 30 | 40 | 10 | 40 | 68 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:34:36 | chlorella_low | clear |  | 15 | 50 | 30 | 40 | 9 | 40 | 69 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:34:41 | chlorella_low | clear |  | 15 | 50 | 30 | 40 | 10 | 40 | 69 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:34:46 | chlorella_low | clear |  | 15 | 50 | 30 | 40 | 10 | 40 | 69 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:34:51 | chlorella_low | clear |  | 15 | 50 | 30 | 40 | 10 | 40 | 69 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:34:56 | chlorella_low | clear |  | 15 | 50 | 30 | 40 | 11 | 40 | 69 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:35:01 | chlorella_low | clear |  | 15 | 50 | 30 | 40 | 9 | 40 | 69 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:35:06 | chlorella_low | clear |  | 15 | 50 | 30 | 40 | 9 | 40 | 69 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:35:11 | chlorella_low | clear |  | 15 | 50 | 30 | 40 | 10 | 40 | 69 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:35:16 | chlorella_low | clear |  | 15 | 50 | 30 | 40 | 10 | 40 | 69 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:35:21 | chlorella_low | clear |  | 16 | 50 | 30 | 40 | 10 | 40 | 69 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:35:26 | chlorella_low | clear |  | 16 | 50 | 30 | 40 | 11 | 40 | 69 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:35:31 | chlorella_low | clear |  | 16 | 50 | 30 | 40 | 11 | 40 | 69 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:35:36 | chlorella_low | clear |  | 16 | 50 | 30 | 40 | 11 | 40 | 69 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:35:41 | chlorella_low | clear |  | 16 | 50 | 30 | 40 | 11 | 40 | 69 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:35:46 | chlorella_low | clear |  | 16 | 50 | 30 | 40 | 10 | 40 | 69 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:35:51 | chlorella_low | clear |  | 16 | 50 | 30 | 40 | 10 | 40 | 69 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:35:56 | chlorella_low | clear |  | 15 | 50 | 30 | 40 | 10 | 40 | 69 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:36:01 | chlorella_low | clear |  | 20 | 50 | 30 | 40 | 9 | 40 | 69 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:36:06 | chlorella_low | clear |  | 19 | 50 | 30 | 40 | 9 | 40 | 69 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:36:11 | chlorella_low | clear |  | 19 | 50 | 30 | 40 | 8 | 40 | 69 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:36:16 | chlorella_low | clear |  | 14 | 50 | 30 | 40 | 9 | 40 | 69 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:36:21 | chlorella_low | clear |  | 20 | 50 | 30 | 40 | 9 | 40 | 69 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:36:26 | chlorella_low | clear |  | 14 | 50 | 30 | 40 | 9 | 40 | 69 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:36:31 | chlorella_low | clear |  | 14 | 50 | 30 | 40 | 9 | 40 | 69 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:36:36 | chlorella_low | clear |  | 21 | 50 | 29 | 40 | 10 | 40 | 69 | 68 | 64x | 100/100 | 1 | cl1 |
| 22:36:41 | chlorella_low | clear |  | 15 | 50 | 30 | 40 | 10 | 40 | 69 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:36:46 | chlorella_low | clear |  | 16 | 50 | 30 | 40 | 10 | 40 | 69 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:36:51 | chlorella_low | clear |  | 16 | 50 | 30 | 40 | 11 | 40 | 69 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:36:56 | chlorella_low | clear |  | 16 | 50 | 30 | 40 | 10 | 40 | 69 | 67 | 64x | 100/100 | 1 | cl1 |
| 22:50:22 | clean | clear |  | -3 | 50 | 8 | 40 | -18 | 40 | 80 | 95 | 64x | 50/50 | 1 | cl1 |
| 22:50:28 | clean | clear |  | -2 | 50 | 8 | 40 | -17 | 40 | 80 | 95 | 64x | 50/50 | 1 | cl1 |
| 22:50:33 | clean | clear |  | 0 | 50 | 11 | 40 | -17 | 40 | 81 | 96 | 128x | 100/100 | 1 | cl1 |
| 22:52:34 | clean | clear |  | 1 | 50 | 19 | 40 | -30 | 40 | 285 | 245 | 64x | 100/100 | 1 | cl1 |
| 22:52:39 | clean | clear |  | 2 | 50 | 19 | 40 | -30 | 40 | 288 | 248 | 64x | 100/100 | 1 | cl1 |
| 22:52:44 | clean | clear |  | 2 | 50 | 19 | 40 | -30 | 40 | 287 | 244 | 64x | 100/100 | 1 | cl1 |
| 22:52:49 | clean | clear |  | 1 | 50 | 20 | 40 | -30 | 40 | 283 | 249 | 64x | 100/100 | 1 | cl1 |
| 22:52:54 | clean | clear |  | 1 | 50 | 19 | 40 | -30 | 40 | 291 | 249 | 64x | 100/100 | 1 | cl1 |
| 22:52:59 | clean | clear |  | 1 | 50 | 19 | 40 | -30 | 40 | 290 | 250 | 64x | 100/100 | 1 | cl1 |
| 22:53:04 | clean | clear |  | 1 | 50 | 19 | 40 | -29 | 40 | 289 | 245 | 64x | 100/100 | 1 | cl1 |
| 22:53:09 | clean | clear |  | 2 | 50 | 19 | 40 | -29 | 40 | 287 | 247 | 64x | 100/100 | 1 | cl1 |
| 22:53:14 | clean | clear |  | 1 | 50 | 19 | 40 | -29 | 40 | 292 | 250 | 64x | 100/100 | 1 | cl1 |
| 22:53:19 | clean | clear |  | 1 | 50 | 19 | 40 | -30 | 40 | 294 | 250 | 64x | 100/100 | 1 | cl1 |
| 22:53:24 | clean | clear |  | 1 | 50 | 19 | 40 | -30 | 40 | 296 | 252 | 64x | 100/100 | 1 | cl1 |
| 22:53:29 | clean | clear |  | 2 | 50 | 19 | 40 | -30 | 40 | 297 | 254 | 64x | 100/100 | 1 | cl1 |
| 22:53:34 | clean | clear |  | 2 | 50 | 20 | 40 | -30 | 40 | 297 | 255 | 64x | 100/100 | 1 | cl1 |
| 22:53:39 | clean | clear |  | 1 | 50 | 19 | 40 | -30 | 40 | 300 | 256 | 64x | 100/100 | 1 | cl1 |
| 22:53:44 | clean | clear |  | 1 | 50 | 20 | 40 | -30 | 40 | 299 | 256 | 64x | 100/100 | 1 | cl1 |
| 22:53:49 | clean | clear |  | 1 | 50 | 19 | 40 | -29 | 40 | 299 | 256 | 64x | 100/100 | 1 | cl1 |
| 22:53:54 | clean | clear |  | 1 | 50 | 19 | 40 | -30 | 40 | 299 | 256 | 64x | 100/100 | 1 | cl1 |
| 22:53:59 | clean | clear |  | 1 | 50 | 20 | 40 | -30 | 40 | 300 | 256 | 64x | 100/100 | 1 | cl1 |
| 22:54:04 | clean | clear |  | 1 | 50 | 20 | 40 | -30 | 40 | 300 | 256 | 64x | 100/100 | 1 | cl1 |
| 22:54:09 | clean | clear |  | 1 | 50 | 20 | 40 | -29 | 40 | 300 | 257 | 64x | 100/100 | 1 | cl1 |
| 22:54:14 | clean | clear |  | 1 | 50 | 19 | 40 | -29 | 40 | 301 | 257 | 64x | 100/100 | 1 | cl1 |
| 22:54:19 | clean | clear |  | 1 | 50 | 19 | 40 | -30 | 40 | 301 | 257 | 64x | 100/100 | 1 | cl1 |
| 22:54:24 | clean | clear |  | 1 | 50 | 19 | 40 | -30 | 40 | 301 | 258 | 64x | 100/100 | 1 | cl1 |
| 22:54:29 | clean | clear |  | 1 | 50 | 19 | 40 | -29 | 40 | 301 | 257 | 64x | 100/100 | 1 | cl1 |
| 22:54:34 | clean | clear |  | 1 | 50 | 20 | 40 | -29 | 40 | 300 | 257 | 64x | 100/100 | 1 | cl1 |
| 22:54:39 | clean | clear |  | 1 | 50 | 19 | 40 | -29 | 40 | 301 | 257 | 64x | 100/100 | 1 | cl1 |
| 22:54:44 | clean | clear |  | 1 | 50 | 19 | 40 | -30 | 40 | 299 | 257 | 64x | 100/100 | 1 | cl1 |
| 22:54:49 | clean | clear |  | 1 | 50 | 19 | 40 | -29 | 40 | 301 | 258 | 64x | 100/100 | 1 | cl1 |
| 22:54:54 | clean | clear |  | 1 | 50 | 19 | 40 | -29 | 40 | 300 | 256 | 64x | 100/100 | 1 | cl1 |
| 22:54:59 | clean | clear |  | 1 | 50 | 20 | 40 | -29 | 40 | 300 | 256 | 64x | 100/100 | 1 | cl1 |
| 22:55:04 | clean | clear |  | 1 | 50 | 19 | 40 | -29 | 40 | 301 | 257 | 64x | 100/100 | 1 | cl1 |
| 22:55:09 | clean | clear |  | 1 | 50 | 20 | 40 | -30 | 40 | 301 | 258 | 64x | 100/100 | 1 | cl1 |
| 22:55:14 | clean | clear |  | 0 | 50 | 20 | 40 | -29 | 40 | 303 | 258 | 64x | 100/100 | 1 | cl1 |
| 22:55:19 | clean | clear |  | 0 | 50 | 19 | 40 | -29 | 40 | 302 | 258 | 64x | 100/100 | 1 | cl1 |
| 22:55:24 | clean | clear |  | 1 | 50 | 19 | 40 | -30 | 40 | 302 | 258 | 64x | 100/100 | 1 | cl1 |
| 22:55:29 | clean | clear |  | 1 | 50 | 20 | 40 | -29 | 40 | 303 | 258 | 64x | 100/100 | 1 | cl1 |
| 22:55:34 | clean | clear |  | 1 | 50 | 19 | 40 | -29 | 40 | 302 | 258 | 64x | 100/100 | 1 | cl1 |
| 22:55:39 | clean | clear |  | 1 | 50 | 20 | 40 | -29 | 40 | 302 | 257 | 64x | 100/100 | 1 | cl1 |
| 22:55:44 | clean | clear |  | 1 | 50 | 20 | 40 | -29 | 40 | 302 | 258 | 64x | 100/100 | 1 | cl1 |
| 22:55:49 | clean | clear |  | 0 | 50 | 20 | 40 | -29 | 40 | 303 | 258 | 64x | 100/100 | 1 | cl1 |
| 22:55:54 | clean | clear |  | 0 | 50 | 20 | 40 | -29 | 40 | 303 | 258 | 64x | 100/100 | 1 | cl1 |
| 22:55:59 | clean | clear |  | 0 | 50 | 20 | 40 | -29 | 40 | 303 | 258 | 64x | 100/100 | 1 | cl1 |
| 22:56:04 | clean | clear |  | 2 | 50 | 19 | 40 | -29 | 40 | 304 | 259 | 64x | 100/100 | 1 | cl1 |
| 22:56:09 | clean | clear |  | 1 | 50 | 20 | 40 | -29 | 40 | 304 | 259 | 64x | 100/100 | 1 | cl1 |

**Mean dark-subtracted spectra** (`diff = lit − dark`, counts) per sample label and setting, all runs. Under blue the LED's own light is F2/F3 and chlorophyll fluorescence is F8; under amber the LED is F5/F6, phycocyanin F7 and chlorophyll F8.

| Label | Gain | Duty b/a | Runs | diff_blue F1…NIR | diff_amber F1…NIR | F8/F3 blue | F8/F6 amber | F7/F6 amber |
|---|---|---|---|---|---|---|---|---|
| chlorella_high | 128x | 30/30 | 36 | 16 382 388 33 16 12 24 40 575 11 | 12 10 24 11 316 729 44 19 353 26 | 0.103 | 0.026 | 0.060 |
| chlorella_high | 128x | 50/50 | 36 | 26 632 643 55 26 20 40 66 950 19 | 19 17 39 18 520 1202 73 31 581 44 | 0.103 | 0.026 | 0.061 |
| chlorella_high | 128x | 70/70 | 36 | 36 880 899 77 37 28 55 92 1326 26 | 27 23 55 26 718 1667 101 43 806 61 | 0.102 | 0.026 | 0.061 |
| chlorella_high | 128x | 100/100 | 54 | 51 1245 1275 109 52 40 78 130 1878 38 | 38 33 77 36 1007 2349 143 61 1134 86 | 0.102 | 0.026 | 0.061 |
| chlorella_high | 64x | 30/30 | 2 | 8 190 195 16 8 6 12 21 286 6 | 6 5 12 6 160 369 22 10 180 14 | 0.108 | 0.027 | 0.060 |
| chlorella_high | 64x | 50/50 | 2 | 13 314 324 28 13 10 20 34 474 10 | 10 9 20 9 263 607 37 16 295 22 | 0.105 | 0.026 | 0.061 |
| chlorella_high | 64x | 70/70 | 2 | 18 437 452 38 18 14 28 48 660 13 | 14 12 28 13 366 846 51 23 412 31 | 0.106 | 0.027 | 0.060 |
| chlorella_high | 64x | 100/100 | 3 | 25 611 636 54 26 20 39 68 926 19 | 20 17 39 18 512 1186 72 32 577 44 | 0.107 | 0.027 | 0.061 |
| chlorella_low | 64x | 100/100 | 113 | 24 585 671 55 26 19 37 50 946 18 | 15 13 31 15 397 982 69 21 403 31 | 0.075 | 0.021 | 0.070 |
| clean | 64x | 50/50 | 3 | 16 388 395 32 15 12 21 24 546 10 | 11 10 22 11 301 686 39 13 311 23 | 0.061 | 0.019 | 0.057 |
| clean | 64x | 100/100 | 45 | 104 3580 2881 175 102 84 133 196 3608 50 | 60 50 120 56 1648 3651 165 68 1873 144 | 0.068 | 0.019 | 0.045 |

### Session `log_261126_233237.txt`

- Started 2026-11-26 23:32:37, GUI protocol 5; firmware `sensor-test 0.6.0`, bench protocol 5; board `d1_mini`.
- Messages from the device: `state` 2628, `reading` 2594, `calpt` 660, `test` 648, `detect` 648, `cal` 6, `hello` 3.
- Commands sent: 37 (`o` ×6, `t` ×4, `v` ×3, `k` ×3, `b` ×3, `a` ×3, `s` ×3, `T` ×3, `x` ×3, `G` ×2, `pb100` ×2, `pa100` ×2).

**Timeline (connection events, sample labels set by the user, notes):**

| PC time | Label column | Kind | Text |
|---|---|---|---|
| 23:32:37 | unlabelled | INFO | console started |
| 23:32:45 | unlabelled | INFO | connected to COM9 |
| 23:33:02 | clean | LABEL | clean |
| 23:33:13 | clean | NOTE | sanity check |
| 23:34:06 | clean | INFO | connection closed: disconnected |
| 23:35:20 | clean | INFO | connected to COM9 |
| 23:35:31 | spirulina_high | LABEL | spirulina_high |
| 23:35:48 | spirulina_high | NOTE | this sample has both spirulina nad chlorella mixed in |
| 23:51:25 | spirulina_high | INFO | connection closed: disconnected |
| 23:52:24 | spirulina_high | INFO | connected to COM9 |
| 23:52:43 | clean | LABEL | clean |
| 23:53:00 | spirulina_low | LABEL | spirulina_low |
| 23:53:10 | spirulina_low | NOTE | I've taken the sensor from the previous water to clean water. It's contaminated with both bacteria |
| 00:08:53 | spirulina_low | INFO | connection closed: disconnected |
| 00:08:55 | spirulina_low | INFO | log closed |

**Calibration summaries (`cal`, each distinct one once).** Grid letters per gain row (0.5x … 512x) and LED duty 10 … 100 %: `o` ok, `w` weak, `s` saturated, `u` unstable, `a` ambient light, `-` not measured.

- 23:32:48 · src `stored` · ok True · Calibration passed: 154 of 220 points usable · usable blue 74 / amber 80 · runs 5 · reason ``

```
gain    blue (10..100 %)   amber (10..100 %)
  0.5x  wwwwwwwwww           wwwwwwwwww
    1x  wwwwwwwwww           wwwwwwwwww
    2x  wwwwwwwwwo           wwwwwwoooo
    4x  wwwwoooooo           wwwooooooo
    8x  wwoooooooo           wooooooooo
   16x  wooooooooo           oooooooooo
   32x  oooooooooo           oooooooooo
   64x  oooooooooo           oooooooooo
  128x  oooooooooo           oooooooooo
  256x  oooooooooo           oooooooooo
  512x  oooooooooo           oooooooooo
```


**Detection results per sample label** (the firmware's final answer per test; signals in percent rise over clean water for protocol 5/6, counts for protocol 4):

| Sample label | Tests | Runs | Final answers | `chl_amber` (all runs) | `chl_blue` (all runs) | `pc_amber` (all runs) | Runs with `chl_amber` ≥ 100 % and ≥ its threshold * |
|---|---|---|---|---|---|---|---|
| clean | 9 | 9 | clear 9 | -1 … 1 (median 1, n=9) | 7 … 8 (median 8, n=9) | -15 … -15 (median -15, n=9) | 0 / 9 |
| spirulina_high | 37 | 333 | algae 20, uncertain (inconsistent) 9, uncertain (near_threshold) 8 | 212 … 252 (median 239, n=333) | 51 … 70 (median 56, n=333) | 30 … 41 (median 35, n=333) | 333 / 333 |
| spirulina_low | 34 | 306 | cyano 28, uncertain (inconsistent) 5, algae 1 | 193 … 237 (median 221, n=306) | 24 … 34 (median 29, n=306) | 31 … 50 (median 46, n=306) | 306 / 306 |

\* Offline count for this report, not the firmware's output: how many runs would pass the final rule's cyanobacteria threshold (protocol 6: `chl_amber` ≥ max(100 %, noise threshold)). The answers in the table are what this firmware version decided at the time.

**Every final answer in this session** (time, label, answer, reason, the last run's signals and settings, number of runs, votes of all runs):

| Time | Label | State | Reason | chl_amber | chl_amber_min | chl_blue | chl_blue_min | pc_amber | pc_amber_min | refl_blue | refl_amber | Gain | Duty b/a | Runs | Votes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 23:33:22 | clean | clear |  | 0 | 50 | 8 | 40 | -15 | 40 | 82 | 94 | 128x | 100/100 | 1 | cl1 |
| 23:33:27 | clean | clear |  | 1 | 50 | 7 | 40 | -15 | 40 | 82 | 94 | 128x | 100/100 | 1 | cl1 |
| 23:33:31 | clean | clear |  | 1 | 50 | 7 | 40 | -15 | 40 | 82 | 94 | 128x | 100/100 | 1 | cl1 |
| 23:33:36 | clean | clear |  | -1 | 50 | 8 | 40 | -15 | 40 | 81 | 94 | 128x | 100/100 | 1 | cl1 |
| 23:33:41 | clean | clear |  | 1 | 50 | 8 | 40 | -15 | 40 | 81 | 94 | 128x | 100/100 | 1 | cl1 |
| 23:33:46 | clean | clear |  | 1 | 50 | 8 | 40 | -15 | 40 | 81 | 94 | 128x | 100/100 | 1 | cl1 |
| 23:33:51 | clean | clear |  | 0 | 50 | 7 | 40 | -15 | 40 | 82 | 94 | 128x | 100/100 | 1 | cl1 |
| 23:33:56 | clean | clear |  | 1 | 50 | 8 | 40 | -15 | 40 | 81 | 94 | 128x | 100/100 | 1 | cl1 |
| 23:34:01 | clean | clear |  | -1 | 50 | 7 | 40 | -15 | 40 | 82 | 93 | 128x | 100/100 | 1 | cl1 |
| 23:36:15 | spirulina_high | algae |  | 213 | 57 | 63 | 40 | 31 | 40 | 72 | 82 | 64x | 30/30 | 9 | al9 |
| 23:36:59 | spirulina_high | algae |  | 231 | 50 | 63 | 40 | 33 | 40 | 72 | 82 | 128x | 30/30 | 9 | al9 |
| 23:37:23 | spirulina_high | algae |  | 226 | 50 | 63 | 40 | 34 | 40 | 72 | 81 | 128x | 30/30 | 9 | al9 |
| 23:37:47 | spirulina_high | algae |  | 226 | 50 | 60 | 40 | 34 | 40 | 72 | 81 | 128x | 30/30 | 9 | al9 |
| 23:38:11 | spirulina_high | algae |  | 227 | 50 | 61 | 40 | 32 | 40 | 71 | 81 | 128x | 30/30 | 9 | al9 |
| 23:38:35 | spirulina_high | algae |  | 228 | 50 | 61 | 40 | 33 | 40 | 71 | 81 | 128x | 30/30 | 9 | al9 |
| 23:38:59 | spirulina_high | algae |  | 233 | 50 | 62 | 40 | 35 | 40 | 71 | 80 | 128x | 30/30 | 9 | al9 |
| 23:39:23 | spirulina_high | algae |  | 227 | 50 | 59 | 40 | 33 | 40 | 70 | 79 | 128x | 30/30 | 9 | al9 |
| 23:39:47 | spirulina_high | algae |  | 230 | 50 | 58 | 40 | 37 | 40 | 71 | 78 | 128x | 30/30 | 9 | al8 ne1 |
| 23:40:12 | spirulina_high | algae |  | 228 | 50 | 58 | 40 | 36 | 40 | 71 | 79 | 128x | 30/30 | 9 | al8 ne1 |
| 23:40:36 | spirulina_high | algae |  | 231 | 50 | 58 | 40 | 34 | 40 | 71 | 80 | 128x | 30/30 | 9 | al9 |
| 23:41:00 | spirulina_high | algae |  | 226 | 50 | 59 | 40 | 35 | 40 | 70 | 79 | 128x | 30/30 | 9 | al9 |
| 23:41:24 | spirulina_high | algae |  | 225 | 50 | 59 | 40 | 34 | 40 | 70 | 80 | 128x | 30/30 | 9 | al9 |
| 23:41:48 | spirulina_high | algae |  | 227 | 50 | 59 | 40 | 35 | 40 | 70 | 79 | 128x | 30/30 | 9 | al9 |
| 23:42:12 | spirulina_high | algae |  | 233 | 50 | 59 | 40 | 35 | 40 | 70 | 79 | 128x | 30/30 | 9 | al9 |
| 23:42:36 | spirulina_high | algae |  | 227 | 50 | 55 | 40 | 35 | 40 | 70 | 79 | 128x | 30/30 | 9 | al8 ne1 |
| 23:43:00 | spirulina_high | algae |  | 226 | 50 | 55 | 40 | 35 | 40 | 70 | 79 | 128x | 30/30 | 9 | al9 |
| 23:43:24 | spirulina_high | algae |  | 228 | 50 | 59 | 40 | 34 | 40 | 70 | 79 | 128x | 30/30 | 9 | al9 |
| 23:43:48 | spirulina_high | algae |  | 233 | 50 | 57 | 40 | 35 | 40 | 69 | 78 | 128x | 30/30 | 9 | al8 ne1 |
| 23:44:12 | spirulina_high | algae |  | 233 | 50 | 56 | 40 | 38 | 40 | 70 | 78 | 128x | 30/30 | 9 | al7 ne2 |
| 23:44:36 | spirulina_high | uncertain | inconsistent | 231 | 50 | 54 | 40 | 38 | 40 | 69 | 76 | 128x | 30/30 | 9 | al5 ne4 |
| 23:45:01 | spirulina_high | uncertain | inconsistent | 232 | 50 | 58 | 40 | 38 | 40 | 69 | 76 | 128x | 30/30 | 9 | al3 ne6 |
| 23:45:25 | spirulina_high | uncertain | inconsistent | 231 | 50 | 54 | 40 | 35 | 40 | 69 | 76 | 128x | 30/30 | 9 | al5 ne4 |
| 23:45:49 | spirulina_high | uncertain | inconsistent | 240 | 50 | 54 | 40 | 38 | 40 | 69 | 76 | 128x | 30/30 | 9 | al6 ne3 |
| 23:46:13 | spirulina_high | uncertain | inconsistent | 239 | 50 | 54 | 40 | 38 | 40 | 69 | 76 | 128x | 30/30 | 9 | al3 ne6 |
| 23:46:37 | spirulina_high | uncertain | inconsistent | 234 | 50 | 55 | 40 | 39 | 40 | 68 | 76 | 128x | 30/30 | 9 | al3 ne6 |
| 23:47:01 | spirulina_high | uncertain | inconsistent | 236 | 50 | 55 | 40 | 37 | 40 | 68 | 75 | 128x | 30/30 | 9 | al3 ne6 |
| 23:47:25 | spirulina_high | uncertain | inconsistent | 236 | 50 | 55 | 40 | 38 | 40 | 68 | 75 | 128x | 30/30 | 9 | al3 ne6 |
| 23:47:49 | spirulina_high | uncertain | near_threshold | 235 | 50 | 55 | 40 | 37 | 40 | 68 | 75 | 128x | 30/30 | 9 | al2 ne7 |
| 23:48:13 | spirulina_high | uncertain | near_threshold | 237 | 50 | 55 | 40 | 38 | 40 | 68 | 75 | 128x | 30/30 | 9 | al1 ne8 |
| 23:48:38 | spirulina_high | uncertain | near_threshold | 237 | 50 | 55 | 40 | 38 | 40 | 68 | 75 | 128x | 30/30 | 9 | al2 ne7 |
| 23:49:02 | spirulina_high | uncertain | near_threshold | 237 | 50 | 55 | 40 | 40 | 40 | 68 | 75 | 128x | 30/30 | 9 | al2 ne7 |
| 23:49:26 | spirulina_high | uncertain | near_threshold | 239 | 50 | 56 | 40 | 39 | 40 | 68 | 75 | 128x | 30/30 | 9 | ne9 |
| 23:49:50 | spirulina_high | uncertain | near_threshold | 239 | 50 | 51 | 40 | 39 | 40 | 68 | 75 | 128x | 30/30 | 9 | ne9 |
| 23:50:14 | spirulina_high | uncertain | near_threshold | 231 | 50 | 56 | 40 | 39 | 40 | 68 | 75 | 128x | 30/30 | 9 | ne9 |
| 23:50:38 | spirulina_high | uncertain | near_threshold | 239 | 50 | 51 | 40 | 39 | 40 | 68 | 75 | 128x | 30/30 | 9 | ne9 |
| 23:51:02 | spirulina_high | uncertain | inconsistent | 225 | 50 | 55 | 40 | 36 | 40 | 68 | 76 | 128x | 30/30 | 9 | al5 ne4 |
| 23:53:40 | spirulina_low | algae |  | 203 | 50 | 32 | 40 | 34 | 40 | 62 | 72 | 128x | 30/30 | 9 | al9 |
| 23:55:51 | spirulina_low | uncertain | inconsistent | 222 | 50 | 33 | 40 | 44 | 40 | 60 | 69 | 128x | 30/30 | 9 | cy6 ne3 |
| 23:56:15 | spirulina_low | uncertain | inconsistent | 222 | 50 | 32 | 40 | 47 | 40 | 60 | 69 | 128x | 30/30 | 9 | cy6 ne3 |
| 23:56:39 | spirulina_low | cyano |  | 225 | 50 | 33 | 40 | 48 | 40 | 60 | 69 | 128x | 30/30 | 9 | cy8 ne1 |
| 23:57:03 | spirulina_low | cyano |  | 225 | 50 | 33 | 40 | 45 | 40 | 60 | 69 | 128x | 30/30 | 9 | cy9 |
| 23:57:28 | spirulina_low | cyano |  | 224 | 50 | 33 | 40 | 47 | 40 | 60 | 69 | 128x | 30/30 | 9 | cy9 |
| 23:57:52 | spirulina_low | cyano |  | 226 | 50 | 28 | 40 | 49 | 40 | 60 | 69 | 128x | 30/30 | 9 | cy9 |
| 23:58:16 | spirulina_low | cyano |  | 222 | 50 | 32 | 40 | 49 | 40 | 60 | 70 | 128x | 30/30 | 9 | cy9 |
| 23:58:40 | spirulina_low | cyano |  | 223 | 50 | 27 | 40 | 50 | 40 | 60 | 69 | 128x | 30/30 | 9 | cy9 |
| 23:59:04 | spirulina_low | cyano |  | 220 | 50 | 30 | 40 | 48 | 40 | 61 | 70 | 128x | 30/30 | 9 | cy9 |
| 23:59:28 | spirulina_low | cyano |  | 221 | 50 | 31 | 40 | 49 | 40 | 61 | 70 | 128x | 30/30 | 9 | cy9 |
| 23:59:52 | spirulina_low | cyano |  | 214 | 50 | 32 | 40 | 49 | 40 | 60 | 69 | 128x | 30/30 | 9 | cy9 |
| 00:00:16 | spirulina_low | cyano |  | 214 | 50 | 31 | 40 | 49 | 40 | 61 | 69 | 128x | 30/30 | 9 | cy9 |
| 00:00:40 | spirulina_low | cyano |  | 219 | 50 | 31 | 40 | 48 | 40 | 61 | 70 | 128x | 30/30 | 9 | cy9 |
| 00:01:04 | spirulina_low | cyano |  | 218 | 50 | 31 | 40 | 47 | 40 | 61 | 70 | 128x | 30/30 | 9 | cy9 |
| 00:01:28 | spirulina_low | cyano |  | 221 | 50 | 31 | 40 | 49 | 40 | 61 | 70 | 128x | 30/30 | 9 | cy9 |
| 00:01:52 | spirulina_low | cyano |  | 216 | 50 | 27 | 40 | 50 | 40 | 60 | 69 | 128x | 30/30 | 9 | cy9 |
| 00:02:16 | spirulina_low | cyano |  | 214 | 50 | 32 | 40 | 47 | 40 | 60 | 69 | 128x | 30/30 | 9 | cy9 |
| 00:02:40 | spirulina_low | cyano |  | 214 | 50 | 27 | 40 | 47 | 40 | 60 | 69 | 128x | 30/30 | 9 | cy9 |
| 00:03:05 | spirulina_low | cyano |  | 215 | 50 | 28 | 40 | 47 | 40 | 60 | 69 | 128x | 30/30 | 9 | cy9 |
| 00:03:29 | spirulina_low | cyano |  | 216 | 50 | 28 | 40 | 48 | 40 | 60 | 69 | 128x | 30/30 | 9 | cy9 |
| 00:03:53 | spirulina_low | cyano |  | 206 | 50 | 27 | 40 | 47 | 40 | 60 | 69 | 128x | 30/30 | 9 | cy9 |
| 00:04:17 | spirulina_low | cyano |  | 213 | 50 | 26 | 40 | 46 | 40 | 61 | 70 | 128x | 30/30 | 9 | cy9 |
| 00:04:41 | spirulina_low | cyano |  | 213 | 50 | 26 | 40 | 46 | 40 | 61 | 70 | 128x | 30/30 | 9 | cy9 |
| 00:05:05 | spirulina_low | cyano |  | 205 | 50 | 27 | 40 | 46 | 40 | 60 | 70 | 128x | 30/30 | 9 | cy9 |
| 00:05:29 | spirulina_low | cyano |  | 207 | 50 | 27 | 40 | 47 | 40 | 60 | 69 | 128x | 30/30 | 9 | cy9 |
| 00:05:53 | spirulina_low | cyano |  | 204 | 50 | 27 | 40 | 46 | 40 | 60 | 70 | 128x | 30/30 | 9 | cy8 ne1 |
| 00:06:17 | spirulina_low | cyano |  | 204 | 50 | 27 | 40 | 46 | 40 | 60 | 70 | 128x | 30/30 | 9 | cy9 |
| 00:06:41 | spirulina_low | cyano |  | 206 | 50 | 27 | 40 | 47 | 40 | 60 | 69 | 128x | 30/30 | 9 | cy9 |
| 00:07:05 | spirulina_low | cyano |  | 207 | 50 | 27 | 40 | 45 | 40 | 60 | 69 | 128x | 30/30 | 9 | cy7 ne2 |
| 00:07:29 | spirulina_low | cyano |  | 201 | 50 | 26 | 40 | 45 | 40 | 61 | 70 | 128x | 30/30 | 9 | cy7 ne2 |
| 00:07:53 | spirulina_low | uncertain | inconsistent | 199 | 50 | 26 | 40 | 44 | 40 | 61 | 71 | 128x | 30/30 | 9 | cy6 ne3 |
| 00:08:17 | spirulina_low | uncertain | inconsistent | 201 | 50 | 26 | 40 | 45 | 40 | 61 | 70 | 128x | 30/30 | 9 | cy6 ne3 |
| 00:08:41 | spirulina_low | uncertain | inconsistent | 193 | 50 | 25 | 40 | 45 | 40 | 61 | 70 | 128x | 30/30 | 9 | cy6 ne3 |

**Mean dark-subtracted spectra** (`diff = lit − dark`, counts) per sample label and setting, all runs. Under blue the LED's own light is F2/F3 and chlorophyll fluorescence is F8; under amber the LED is F5/F6, phycocyanin F7 and chlorophyll F8.

| Label | Gain | Duty b/a | Runs | diff_blue F1…NIR | diff_amber F1…NIR | F8/F3 blue | F8/F6 amber | F7/F6 amber |
|---|---|---|---|---|---|---|---|---|
| clean | 128x | 100/100 | 9 | 69 1579 1589 127 59 49 83 98 2079 36 | 43 37 89 41 1199 2714 146 50 1274 95 | 0.062 | 0.018 | 0.054 |
| spirulina_high | 128x | 30/30 | 72 | 19 398 413 36 17 14 25 37 569 12 | 13 12 24 12 310 701 59 44 357 29 | 0.090 | 0.063 | 0.084 |
| spirulina_high | 128x | 50/50 | 72 | 32 659 684 59 28 23 41 62 941 20 | 21 19 40 20 509 1157 98 72 589 48 | 0.091 | 0.062 | 0.085 |
| spirulina_high | 128x | 70/70 | 72 | 44 919 957 83 38 32 57 86 1314 28 | 29 27 56 28 706 1610 137 101 819 67 | 0.090 | 0.063 | 0.085 |
| spirulina_high | 128x | 100/100 | 108 | 63 1301 1359 118 55 45 80 122 1864 40 | 40 37 79 39 991 2271 193 142 1153 95 | 0.090 | 0.063 | 0.085 |
| spirulina_high | 64x | 30/30 | 2 | 10 209 218 18 8 8 12 20 296 6 | 6 6 12 6 166 373 31 23 190 16 | 0.092 | 0.062 | 0.083 |
| spirulina_high | 64x | 50/50 | 2 | 16 346 362 30 14 12 21 34 490 10 | 11 10 21 10 272 616 52 38 312 26 | 0.094 | 0.062 | 0.084 |
| spirulina_high | 64x | 70/70 | 2 | 22 480 504 43 20 16 30 47 683 15 | 16 14 30 15 376 856 71 53 432 36 | 0.093 | 0.062 | 0.083 |
| spirulina_high | 64x | 100/100 | 3 | 32 680 716 61 28 23 42 67 969 21 | 22 20 42 21 532 1211 101 75 616 51 | 0.094 | 0.062 | 0.083 |
| spirulina_low | 128x | 30/30 | 68 | 16 343 357 30 14 12 20 27 482 9 | 11 10 22 11 281 626 57 37 333 25 | 0.076 | 0.059 | 0.091 |
| spirulina_low | 128x | 50/50 | 68 | 27 567 592 50 23 20 33 44 797 15 | 18 16 35 17 462 1034 94 61 549 42 | 0.074 | 0.059 | 0.091 |
| spirulina_low | 128x | 70/70 | 68 | 38 790 827 70 32 27 46 61 1112 21 | 25 22 49 24 642 1442 132 85 765 58 | 0.074 | 0.059 | 0.092 |
| spirulina_low | 128x | 100/100 | 102 | 54 1118 1173 99 46 39 66 87 1575 30 | 35 31 70 34 901 2031 186 120 1076 82 | 0.074 | 0.059 | 0.092 |

### Session `log_261130_130837.txt`

- Started 2026-11-30 13:08:37, GUI protocol 6; firmware `sensor-test 0.7.0`, bench protocol 6; board `d1_mini`.
- Messages from the device: `calpt` 440, `state` 22, `reading` 8, `cal` 4, `hello` 2, `test` 2, `detect` 2, `error` 1.
- Commands sent: 14 (`s` ×4, `t` ×3, `k` ×2, `o` ×2, `b` ×1, `a` ×1, `v` ×1).

**Timeline (connection events, sample labels set by the user, notes):**

| PC time | Label column | Kind | Text |
|---|---|---|---|
| 13:08:37 | unlabelled | INFO | console started |
| 13:08:42 | unlabelled | INFO | connected to COM10 |
| 13:09:25 | unlabelled | INFO | connection closed: connection lost: GetOverlappedResult failed (PermissionError(13, 'Access is denied.', None, 5)) |
| 13:10:54 | unlabelled | INFO | connected to COM10 |
| 13:11:17 | unlabelled | INFO | connection closed: disconnected |
| 13:11:17 | unlabelled | INFO | log closed |

**Calibration summaries (`cal`, each distinct one once).** Grid letters per gain row (0.5x … 512x) and LED duty 10 … 100 %: `o` ok, `w` weak, `s` saturated, `u` unstable, `a` ambient light, `-` not measured.

- 13:08:43 · src `stored` · ok True · Calibration passed: 154 of 220 points usable · usable blue 74 / amber 80 · runs 5 · reason ``

```
gain    blue (10..100 %)   amber (10..100 %)
  0.5x  wwwwwwwwww           wwwwwwwwww
    1x  wwwwwwwwww           wwwwwwwwww
    2x  wwwwwwwwwo           wwwwwwoooo
    4x  wwwwoooooo           wwwooooooo
    8x  wwoooooooo           wooooooooo
   16x  wooooooooo           oooooooooo
   32x  oooooooooo           oooooooooo
   64x  oooooooooo           oooooooooo
  128x  oooooooooo           oooooooooo
  256x  oooooooooo           oooooooooo
  512x  oooooooooo           oooooooooo
```


**Detection results per sample label** (the firmware's final answer per test; signals in percent rise over clean water for protocol 5/6, counts for protocol 4):

| Sample label | Tests | Runs | Final answers | `chl_amber` (all runs) | `chl_blue` (all runs) | `pc_amber` (all runs) | Runs with `chl_amber` ≥ 100 % and ≥ its threshold * |
|---|---|---|---|---|---|---|---|
| unlabelled | 2 | 2 | uncertain (low_reflection) 1, clear 1 | -100 … -7 (median -53.5, n=2) | -100 … 14 (median -43, n=2) | 22 … 1491 (median 756.5, n=2) | 0 / 2 |

\* Offline count for this report, not the firmware's output: how many runs would pass the final rule's cyanobacteria threshold (protocol 6: `chl_amber` ≥ max(100 %, noise threshold)). The answers in the table are what this firmware version decided at the time.

**Every final answer in this session** (time, label, answer, reason, the last run's signals and settings, number of runs, votes of all runs):

| Time | Label | State | Reason | chl_amber | chl_amber_min | chl_blue | chl_blue_min | pc_amber | refl_blue | refl_amber | move_blue | move_amber | Gain | Duty b/a | Runs | Votes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 13:11:05 | unlabelled | uncertain | low_reflection | -100 | 100 | -100 | 40 | 1491 | 0 | 0 | 0 | 0 | 64x | 50/50 | 1 | in1 |
| 13:11:15 | unlabelled | clear |  | -7 | 100 | 14 | 40 | 22 | 49 | 54 | 0 | 0 | 64x | 50/50 | 1 | cl1 |

**Mean dark-subtracted spectra** (`diff = lit − dark`, counts) per sample label and setting, all runs. Under blue the LED's own light is F2/F3 and chlorophyll fluorescence is F8; under amber the LED is F5/F6, phycocyanin F7 and chlorophyll F8.

| Label | Gain | Duty b/a | Runs | diff_blue F1…NIR | diff_amber F1…NIR | F8/F3 blue | F8/F6 amber | F7/F6 amber |
|---|---|---|---|---|---|---|---|---|
| unlabelled | 64x | 50/50 | 2 | 9 130 121 16 6 6 10 8 250 6 | 4 3 6 4 104 202 16 4 123 9 | 0.066 | 0.020 | 0.079 |


---

# Appendix B. Protocol v1 (`docs/PROTOCOL.md`, full text)

Included unchanged except for heading levels. Section numbers refer to this appendix.

## Protocol v1: boat companion app ↔ boat

> **Status: agreed, 6 December 2026. `proto` = `1`.**
> This file is the contract between the companion app and the boat. To change it: change this
> file first, then both sides; a breaking change bumps `proto`. Adding an optional field does
> not.
>
> The app and its simulator speak this protocol (milestone M9). The boat side is the BoatLink
> library in `firmware/lib/BoatLink/` (M10 / M11, section 12). 7 Dec 2026: the wired USB
> serial link was dropped (Bluetooth LE only) and the ESP32-S3 dev board pins were added
> (section 10.1); no message changed.

The boat side is one C library, **BoatLink**, that the boat firmware includes, like
BacteriaSensor: one header, `boatlink_begin()` in `setup()`, `boatlink_update()` in every
`loop()`. BoatLink speaks this protocol, keeps the arm / mission rules, stores the route,
records each run on the SD card and runs the bacteria sensor through BacteriaSensor. The boat
code drives the boat, decides when to sample and tells BoatLink where it is (section 12).

### 1. Who does what

| BoatLink (library) | Boat code (navigation firmware) |
|---|---|
| Bluetooth LE, framing, parsing, answers, the shared key | GPS, compass, motors, navigation, turbidity |
| Arm / start / disarm / E-stop rules and the mode (section 7) | Drives **only** while `boatlink_may_drive()` is true; checks it every loop |
| Receives, checks and stores the route (also in flash) | Follows the route; reports the next target and the end |
| Geofence check on every position during a mission | Reports every GPS position; decides what to do when GPS is lost |
| Run log on the SD card, run download | Decides what to do when the SD card fails on a mission |
| Bacteria sensor: tests with position, Sensor-page commands, calibration (calls BacteriaSensor) | Decides **where** to sample, stops, calls `boatlink_take_sample()` |
| | Optional: its own stop switch → `boatlink_stop("switch")` |

The safety rules live in one place (BoatLink), so the app and the boat cannot disagree about
them and the boat code cannot forget one.

### 2. Transport

**Bluetooth LE** (ESP32-S3: the ESP32-S3-DevKitC bench board, the Arduino Nano ESP32). One app
connected at a time.

- Nordic UART Service: service `6E400001-B5A3-F393-E0A9-E50E24DCCA9E`;
  RX `6E400002-B5A3-F393-E0A9-E50E24DCCA9E` (app → boat, write);
  TX `6E400003-B5A3-F393-E0A9-E50E24DCCA9E` (boat → app, notify).
- The boat advertises its name (`BOATLINK_NAME`, e.g. `Sentinel`) and the service UUID. It
  stops advertising while an app is connected.
- Both directions are a **byte stream**: a line may arrive in several packets and a packet
  may hold the end of one line and the start of the next. The receiver collects bytes up to
  `\n`. Each side cuts what it sends into packets of at most MTU − 3 bytes (20 bytes at worst,
  ~240 usually). The app writes with response, so its packets arrive in order and are not lost.

There is no wired link. USB only powers the board and carries BoatLink's debug output (a
serial monitor), never protocol messages.

### 3. Lines

- One JSON object per line, ending in `\n` (a `\r` before it is ignored). Compact: no spaces
  outside strings.
- **ASCII only.** Characters outside ASCII are written as `\uXXXX` escapes. So bytes and
  characters are the same thing everywhere below.
- Every message has a string `t` (its type).
- **Line limits** (with the `\n`): **boat → app 768 bytes**, **app → boat 256 bytes**. Every
  message below fits; long data (a route, a run file) goes in chunks (sections 8 and 10).
  Lines in the run file on the SD card have no limit.
- Receivers ignore fields they do not know. The app logs and ignores a message type it does
  not know; the boat answers an unknown command with `ack` `unknown`.
- A line that cannot be used never crashes either side. The boat answers it with `error`.
- Numbers: `lat` / `lon` WGS84 decimal degrees, 6 decimals (~0.1 m); distances in metres;
  `spd` m/s, 1 decimal; `hdg` whole degrees, 0 = north, clockwise; `bat` and every `pct` whole
  percent; `ms` time in milliseconds (section 3.1); `dur` milliseconds.
- CRC: CRC-32 as in zlib / Ethernet (reflected polynomial `EDB88320`, start `FFFFFFFF`, final
  XOR `FFFFFFFF`) over the bytes, written as 8 lowercase hex digits. Check: CRC of the 9 bytes
  `123456789` is `cbf43926`.

#### 3.1 Time

`ms` is milliseconds since 1970-01-01 UTC once the boat knows the time, from GPS
(`boatlink_set_gps_time`) or else from the app's `time` command (sent on every connect).
Before either, it is milliseconds since the boat started. `tel.clock` says which:
`"gps"`, `"app"` or `"boot"`. GPS time wins over app time. The app also stamps every line with
the PC's time in its session log.

### 4. Session and the shared key

A **session** starts when the app sends `hello` and ends when the link drops (or with the
next `hello`). A new session starts with: a new challenge, not signed in, an empty list of
remembered answers (section 5), no route upload and no run download in progress.

Bluetooth LE has no password by default: anyone in range with a free phone app could connect
and send `arm`. So the boat only obeys an app that knows the **shared key**:

1. The key is `SPRO3G11D`. It is built into the app and into BoatLink (`BOATLINK_KEY`); users
   never type or see it.
2. The boat's `hello` carries `nonce`, the **challenge**: 16 lowercase hex digits, random,
   new for every session.
3. The app sends `auth` with `mac` = the first 16 lowercase hex digits of
   HMAC-SHA256(key = the ASCII bytes of the key, message = the ASCII bytes of `nonce` exactly
   as received). Check: key `SPRO3G11D`, nonce `9f3a61c07be24d18` → `mac` `ac48f70fd29a0003`.
4. The boat computes the same and compares. If they match, the session is **signed in** until
   it ends. If not: `ack` `bad_key`; the app may try again in the same session.

Before signing in, the boat accepts only `hello`, `auth`, `ping`, `time`, `runs`, `run_get`,
`run_stop`, `s_get` and **`estop`**. Every other command is refused with `locked`.
**E-stop is never locked**: anyone may stop the boat.

The key never goes over the air. A listener sees one `mac`, which is good only for that
session's challenge. Limits, honestly: the key is in our source code, so it keeps out
strangers with a phone app, not someone who has read the code. A product would use Bluetooth
pairing with a passkey (an encrypted link); we do not, because pairing on Windows with `bleak`
is unreliable and a stale pairing after re-flashing could lock us out on the demo day.
`hello.key` is false when `BOATLINK_KEY` is empty (bench tests): then nothing is locked and
`auth` is not needed.

### 5. Commands (app → boat)

Every command carries `id`: an integer from 1 to 2147483647, increasing within an app
session. The boat answers **every** command with exactly one `ack`, at once, before any
other message the command causes:

```json
{"t":"ack","id":12,"cmd":"arm","ok":false,"why":"not_armed"}
```

`cmd` repeats the command's `t`; `why` is present only when `ok` is false (section 5.2).

- **Re-sending is safe.** The boat remembers the answers to the last 8 commands of the
  session. A command with the same `id` and `t` as a remembered one gets the same `ack` again
  but is **not done again**. The app re-sends `estop` every 0.5 s until its `ack` arrives.
- A command without a usable `id` gets `error` `no_id` and is not done, **except `estop`,
  which is always done**.
- Long work (a test, a calibration, a download) reports through its own messages after the
  `ack`.

#### 5.1 The commands

| `t` | Fields | What the boat does |
|---|---|---|
| `hello` | | starts a new session (section 4); answers `ack`, then `hello`, `tel`, `sensor`, `cal` |
| `auth` | `mac` | signs the session in (section 4). Refused: `bad_key`, `bad` |
| `ping` | | nothing (a link check) |
| `time` | `utc` (ms since 1970, UTC) | sets its clock, unless it has GPS time |
| `arm` | optional `no_fix_ok` (`true`) | → `ready`. Already armed: ok, nothing changes. Refused, checked in this order: `no_route`, `no_sd`, `busy` (the sensor is testing or calibrating), `no_fix` (no GPS fix and no `no_fix_ok`), `outside_fence` (has a fix outside the geofence) |
| `start` | | `ready` → `mission`. Already on a mission: ok, nothing changes. Refused: `not_armed`, `no_sd` |
| `disarm` | | `ready` / `mission` → `idle`, stops at once; `stopped` → `idle`. Always ok |
| `estop` | | → `stopped`, stops at once. Always ok: also when already stopped, also when not signed in |
| `route_begin` | `route` (id), `n` (pieces), `len` (bytes), `crc` | starts a route upload; replaces an unfinished one. Refused: `armed`, `too_big` (not enough memory), `bad` |
| `route_chunk` | `i` (0 … n − 1), `d` (the piece) | keeps the piece (the same `i` again replaces it). Refused: `armed`, `bad` (no upload, `i` out of range) |
| `route_end` | | checks the route (section 8); ok → it replaces the stored route. Refused: `armed`, `incomplete`, `checksum`, `bad`; the old route stays |
| `runs` | | `ack`, then the list of runs (section 10.4) |
| `run_get` | `run` (id), optional `from` (first piece, default 0) | `ack`, then the pieces and `run_end` (section 10.4); replaces a download still going out. Refused: `no_run`, `recording`, `no_sd` |
| `run_stop` | | stops a download that is going out (no `run_end`). Always ok |
| `s_led` | `led` (`off` / `blue` / `amber`), `pct` (0–100) | LED test: `bacteria_set_led` |
| `s_read` | | one `reading`: `bacteria_read_now` |
| `s_test` | | one test: `srun` per run, then `sample`: `bacteria_start_test` |
| `s_cal` | | calibration with clean water, ~30 min, progress in `sensor`, then `cal`: `bacteria_start_calibration` |
| `s_stop` | | stops a test (no result) or a calibration (the old one stays): `bacteria_stop` |
| `s_set` | `gain` (index 0–10) and / or `pct` (test LED power 10–100) | `bacteria_set_gain` / `bacteria_set_test_power`, kept until restart |
| `s_get` | | `sensor`, every `calpt` (about 10 per second), then `cal` |

Sensor commands other than `s_get` are refused with `armed` while the boat is armed, `busy`
when BacteriaSensor refuses (a test or calibration runs; `s_stop` still works) and
`no_sensor` when the AS7341 does not answer.

A test the app asked for (`s_test`) and one the boat started itself send the same messages.
The boat does not record who asked; the app's session log has its own `s_test` line.

#### 5.2 Refusal reasons (`ack.why`)

| `why` | Meaning |
|---|---|
| `unknown` | unknown command `t` |
| `bad` | missing or wrong field, or a route that fails a check (section 8) |
| `locked` | the session is not signed in (section 4) |
| `bad_key` | `auth` with the wrong `mac` |
| `armed` | not allowed while armed |
| `not_armed` | `start` while not armed |
| `no_route` | `arm` with no route stored |
| `no_sd` | the SD card is missing or not working |
| `no_fix` | `arm` without a GPS fix (section 5.3) |
| `outside_fence` | `arm` with a GPS fix outside the geofence |
| `too_big` | not enough memory for the route |
| `incomplete` | `route_end` with pieces missing |
| `checksum` | `route_end`: `len` or `crc` does not match |
| `no_run` | `run_get` for a run that is not on the card |
| `recording` | `run_get` for the run being recorded now |
| `busy` | the sensor is testing or calibrating |
| `no_sensor` | the AS7341 does not answer |

#### 5.3 Arm without a GPS fix (indoor tests)

`arm` needs a GPS fix. Indoors there is none, so:

1. The user clicks **Arm**; the boat refuses `no_fix`. The app shows the refusal inline and,
   under the Arm button, a checkbox **"Arm without GPS fix (indoor test)"**.
2. With the box ticked, the next click sends `arm` with `"no_fix_ok":true`. The boat arms and
   sends event `armed` with `text` `"no GPS fix"`; the app shows that next to ARMED.
3. The app clears the box after arming, on disconnect and 30 s after it was ticked.

`no_fix_ok` skips only the fix. With a fix, the geofence is checked as usual; without one it
is checked as soon as a fix comes during the mission. The SD card is needed either way.

### 6. Messages (boat → app)

| `t` | When | Fields |
|---|---|---|
| `hello` | after the `hello` command | `proto` (1), `fw` (e.g. `"boatlink-1.0"`), `board` (`"esp32s3_devkitc"`, `"nano_esp32"`), `boat` (name), `boot` (random 1–65535 per power-up: a new value means the boat restarted), `up` (seconds since start), `nonce`, `key` (true when a key is set) |
| `tel` | every 0.5 s while connected, and at once after every mode change | below |
| `ack` | every command | `id`, `cmd`, `ok`, `why` |
| `event` | something happened | `ms`, `what`, optional `text` |
| `error` | a line could not be used | `why` (`bad_json`, `no_type`, `no_id`, `too_long`), `text` (the first 40 characters of the line) |
| `sensor`, `reading`, `srun`, `sample`, `cal`, `calpt` | section 9 | |
| `runs`, `run_chunk`, `run_end` | section 10.4 | |

#### 6.1 `tel`

```json
{"t":"tel","ms":1796561315320,"clock":"gps","arm":"armed","mode":"mission","lat":54.909889,"lon":9.782853,"fix":true,"hdg":273,"spd":1.4,"bat":82,"route":"r12a84a1c","wp":2,"smp":4,"sd":true}
```

| Field | Meaning |
|---|---|
| `ms`, `clock` | time and where it comes from (section 3.1) |
| `arm` | `"disarmed"` / `"armed"` |
| `mode` | `"idle"` / `"ready"` / `"mission"` / `"stopped"` (section 7) |
| `lat`, `lon` | last position from the boat code; `null` before the first one |
| `fix` | the position is from a current GPS fix |
| `hdg`, `spd`, `bat` | as the boat code reports them; `null` when unknown |
| `route` | id of the stored route, or `null` |
| `wp` | next target: 0 … n − 1 a waypoint, n (the number of waypoints) the end point; `-1` when not on a mission |
| `smp` | samples taken since the last `start` |
| `sd` | the SD card works |

Why every 0.5 s: it keeps the shown position and state fresh, and the app sees within about
1.5 s that the boat went out of range. It does not delay an E-stop: the boat acts on `estop`
the moment it arrives (BoatLink sets the stop in the Bluetooth receive handler, so
`boatlink_may_drive()` is false even before the next `loop()`), and the app knows it worked
from the `ack`, usually within 0.1 s. The power cost is small next to the motors.

#### 6.2 `event.what`

| `what` | When | `text` |
|---|---|---|
| `armed` | `arm` accepted | `"no GPS fix"` when armed without one |
| `disarmed` | `disarm` while armed | |
| `started` | `start` accepted | the run id |
| `estop` | `estop` while not already stopped | |
| `stopped` | the boat code stopped (`boatlink_stop`) | its reason, e.g. `"switch"`, `"no GPS"` |
| `fence` | outside the geofence on a mission: stopped | |
| `mission_done` | end point reached: disarmed | |
| `route_stored` | `route_end` accepted | the route id |
| `sd_error` | the SD card failed or was removed | what failed |
| `note` | the boat code wrote a note (`boatlink_note`) | the note |

### 7. Modes and rules (kept by BoatLink)

| `mode` | `arm` | May drive | Meaning |
|---|---|---|---|
| `idle` | disarmed | no | at start-up, after `disarm`, after the end point |
| `ready` | armed | no | armed, waiting for `start` |
| `mission` | armed | **yes** | following the route; carries on when the link drops |
| `stopped` | disarmed | no | after `estop`, the geofence or the boat code's own stop |

| From | Cause | To | Event |
|---|---|---|---|
| `idle`, `stopped` | `arm` accepted | `ready` | `armed` |
| `ready` | `start` accepted | `mission` (a run starts) | `started` |
| `ready`, `mission` | `disarm` | `idle` | `disarmed` |
| `stopped` | `disarm` | `idle` | |
| `ready`, `mission` | `estop` | `stopped` | `estop` |
| `idle` | `estop` | `stopped` | `estop` |
| `mission` | a position with a fix outside the geofence | `stopped` | `fence` |
| `ready`, `mission` | `boatlink_stop(why)` | `stopped` | `stopped` |
| `mission` | `boatlink_mission_done()` | `idle` | `mission_done` |

- The boat **starts up `idle`** and drives only in `mission` (`boatlink_may_drive()`).
- **No SD card, no mission:** `arm` and `start` need a working card, which holds the only
  complete record of a run.
- A route can only be replaced while disarmed.
- **Losing the link changes nothing.** A mission ends only by `disarm`, `estop`, the
  geofence, the end point or the boat code's own stop.
- **GPS lost on a mission:** the boat code decides (it stops with `boatlink_stop("no GPS")`,
  or keeps going). BoatLink does not check the geofence without a fix.
- **SD card fails on a mission:** BoatLink sends `sd_error`, `tel.sd` becomes false and the
  run file stays unfinished. The mission goes on unless the boat code decides otherwise: it may
  carry on without the card, head straight for the end point (`boatlink_set_target(n)`) or
  stop (`boatlink_stop("no SD")`). The app's live log then holds what it received.
- Sampling on a mission is the boat code's decision. Sensor commands from the app are refused
  while armed.

### 8. Routes

The **route text** is compact JSON with 6 decimals, in this order:

```
{"start":[lat,lon],"wp":[[lat,lon],...],"end":[lat,lon],"fence":[[lat,lon],...]}
```

- `start`: where the boat is launched (for the record and the map; not a target).
- `wp`: the waypoints in order; may be empty. The boat drives them, then to `end`.
- `fence`: the geofence corners in order, at least 3; the polygon closes itself (the last
  corner is not repeated).

**Upload:** the app cuts the text into pieces of at most **160 bytes** and sends
`route_begin` (route id = `"r"` + the CRC of the text; `n` pieces; `len`; `crc`), every
`route_chunk` and `route_end`, each one after the `ack` of the one before. With 160-byte
pieces a `route_chunk` line always fits in 256 bytes.

**`route_end` checks** (refusal in brackets): every piece there (`incomplete`); `len` and
`crc` match (`checksum`); the text parses, `start` and `end` are there, `fence` has at least 3
corners, and `start`, `end` and every waypoint are inside the fence (`bad`). Only then does
the new route replace the stored one. **A route is never half stored:** after any refusal,
and after a disconnect during the upload, the previous route stays.

**No fixed size limit.** BoatLink takes memory for the route when `route_begin` gives its
size and refuses `too_big` if there is not enough. A point takes 8 bytes (two 32-bit integers
in millionths of a degree), so 10 000 waypoints are 80 kB. The route is also kept in flash and
survives a restart (the boat still starts up disarmed). A final product would set real limits;
this proof of concept does not.

### 9. Bacteria sensor

The messages carry the BacteriaSensor library's own structs (`BacteriaSensor.h` section 5),
so BoatLink passes them on unchanged. Arrays of 10 are the channels F1 … F8, Clear, NIR.
`gain` is BacteriaSensor's gain index 0–10 (0.5×, 1×, 2× … 512×). `led` is `"off"`,
`"blue"` or `"amber"`.

| `t` | Taken from | Sent | Fields |
|---|---|---|---|
| `sensor` | `bacteria_status_t` | after `hello`, on every change, after every sensor command; during a calibration when `cal_pct` changes | `found`, `busy`, `testing`, `calibrating`, `cal_pct`, `cal_stored`, `cal_ok` (`calibration_covers`), `led`, `led_pct`, `gain`, `pct` (`test_power_pct`), `fs` (`full_scale`) |
| `reading` | `bacteria_reading_t` | every new reading; at most 4 per second (extra ones are skipped); **live only, not on the SD card** | `ms`, `src` (`single` / `test` / `calibration`), `phase` (`dark1` / `blue` / `dark2` / `amber`, `""` for a single reading), `led`, `led_pct`, `gain`, `fs`, `sat` (10 × 0 / 1), `ch` (10 counts) |
| `srun` | `bacteria_run_t` | each run of a test (1, or up to 9 with the confirmation) | `ms`, `run`, `runs` (`runs_planned`), `pass`, `gain`, `pb`, `pa` (blue / amber LED power), `sat` (bool), `says`, `reason`, `cal` (`calibrated`), `cyano`, `cyano_min`, `algae`, `algae_min`, `pc`, `back_b`, `back_a`, `move_b`, `move_a`, `dark1`, `blue`, `dark2`, `amber` (10 counts each) |
| `sample` | `bacteria_result_t` + position | the final answer of every test | `ms`, `n` (sample number since start-up), `lat`, `lon`, `fix` (position at the end of the test), `says`, `text`, `reason`, `cyano`, `cyano_min`, `algae`, `back`, `runs`, `runs_cyano`, `dur` |
| `cal` | `bacteria_cal_summary_t` | after `hello`, when a calibration ends, on `s_get` | `stored`, `ok` (only when a calibration just ended: it passed and was saved), `usable_b`, `usable_a` (of 110), `blue`, `amber` (11 strings of 10 letters: one per gain, one letter per power 10 … 100 %) |
| `calpt` | `bacteria_get_calibration_point` | on `s_get`: every point of both LEDs | `led`, `gain`, `pct`, `status`, `min` (`threshold_pct`), `blank` (10), `noise` (10) |

Signals (`cyano`, `algae`, `pc`) are BacteriaSensor's `*_signal_pct`, `cyano_min` /
`algae_min` its `*_threshold_pct`, `back*` its `light_back_*_pct`, `move_*` its
`moving_*_pct`. `ms` is converted from the board's `millis()` to protocol time (section 3.1).
`text` is at most 40 characters.

`says`:

| `says` | BacteriaSensor |
|---|---|
| `cyano` | `BACTERIA_CYANO_FOUND` |
| `algae` | `BACTERIA_NO_CYANO` with `other_algae` (`sample` only) |
| `clear` | `BACTERIA_NO_CYANO` |
| `uncertain` | `BACTERIA_UNCERTAIN`; `reason` says why |
| `none` | `BACTERIA_NO_RESULT` (`srun` only) |

The app shows these and never judges them. Its heat map uses `cyano / cyano_min` and is
labelled a visualisation.

### 10. Runs on the SD card

#### 10.1 The SD card module

A 3.3 V SPI module with the pins `3V3`, `CS`, `MOSI`, `CLK`, `MISO`, `GND`. The ESP32-S3's
pins are 3.3 V too, so it connects directly. Any free pins work: they are set in `BoatLink.h`
(`BOATLINK_SD_CS`, `_MOSI`, `_SCK`, `_MISO`) or in `platformio.ini`.

| Module | ESP32-S3-DevKitC (bench) | Nano ESP32 | Note |
|---|---|---|---|
| 3V3 | 3V3 | 3V3 | the card draws short ~100 mA peaks while writing: a 10 µF capacitor across 3V3–GND at the module helps |
| GND | GND | GND | |
| CS | GPIO39 | D10 | `BOATLINK_SD_CS` |
| MOSI | GPIO40 | D11 (COPI) | |
| CLK | GPIO41 | D13 (SCK) | on the Nano, D13 also drives the on-board LED, which flickers while the card works: harmless |
| MISO | GPIO42 | D12 (CIPO) | |

The rest of the bench board's wiring, so nothing shares a pin: AS7341 SDA GPIO8 / SCL GPIO9,
sensor LEDs blue GPIO4 / amber GPIO5 (LED supply from the 5V pin, which gives USB's 5 V once
the board's IN-OUT pad is bridged), test buttons GPIO6 / 7 / 15. GPIO35–37 are taken by the
board's octal PSRAM. On the Nano: AS7341 on A4 / A5, LEDs D5 / D6. Card: FAT32, at most 32 GB.

**Library: the `SD` library of the ESP32 Arduino core** (`#include <SD.h>`).

- Nothing to install, and it comes with the board support, so the versions always match.
- It sits on the ESP-IDF FAT file system, which is well tested and keeps what was flushed
  when the power is cut with a file open.
- Fast enough with a lot to spare: a run writes a few hundred bytes per second, and reading
  for a download is far faster than Bluetooth.
- Not chosen: **SdFat** (faster, exFAT for cards over 32 GB, but an extra dependency whose API
  changed between versions; we need neither) and **SD_MMC** (needs 4-bit SD wiring, not SPI).

BoatLink tries the card at start-up and again every 5 s while not on a mission, so a card put
in later is found. `tel.sd` shows whether it works.

#### 10.2 The run file

A **run** is everything from `start` until the mission ends. BoatLink writes it to
`/runs/<id>.jsonl`, one message per line, flushed every second. The run id is `r` + the UTC
start time as `YYMMDD_hhmmss` (e.g. `r261206_142310`) when the clock is `gps` or `app`, else
`b` + a 4-digit counter kept in flash (`b0001`, …).

| Line | Fields |
|---|---|
| `run` (first) | `id`, `ms`, `clock`, `route` (id), `start`, `end`, `n_wp`, `n_fence`, `fw`, `boot` |
| `run_wp` | `i` (index of the first), `wp` (up to 20 waypoints), as many lines as needed |
| `run_fence` | `i`, `fence` (up to 20 corners), as many lines as needed |
| `tel` | as live, every 0.5 s, also out of range |
| `event`, `srun`, `sample` | as live |
| `run_close` (last) | `ms`, `why` (the `what` of the event that ended the run), `lines` (lines before this one) |

A run file is **complete** when its last line is `run_close` and `lines` matches.

#### 10.3 The index

After closing a run, BoatLink adds a line to `/runs/index.jsonl`:
`{"id":…,"ms":…,"end_ms":…,"lines":…,"len":…,"crc":…,"done":true}` (`len` and `crc` of the
whole file). At start-up it looks for run files without an index line (left open by a power
cut or a card error) and adds them with `"done":false` and the `len` and `crc` they have. So
listing runs never reads whole files, and an unfinished run can still be downloaded.

#### 10.4 Download

| Direction | `t` | Fields |
|---|---|---|
| boat → app | `runs` | `part` (0 …), `parts`, `runs`: up to 4 index entries per message; the newest 12 runs, newest first, in at most 3 messages. No runs: one message with `"parts":1,"runs":[]` |
| boat → app | `run_chunk` | `run`, `i`, `n`, `d`: bytes `i × 300` … `i × 300 + 299` of the file, as a JSON string |
| boat → app | `run_end` | `run`, `n` (number of pieces), `len`, `crc` (of the whole file) |

- `run_get` sends pieces `from` … n − 1, then `run_end` (only `run_end` when `from` ≥ n).
  `n` = `len` / 300, rounded up.
- The file is ASCII, so a piece is always a valid string. Escaped, it is at most 600 bytes,
  so a `run_chunk` line always fits in 768 bytes.
- BoatLink sends pieces as fast as Bluetooth takes them, between telemetry and answers, and
  stops when the link drops.
- The app marks a download complete only when it has every piece and `len` and `crc` match;
  otherwise it asks again with `from` = the first missing piece. A complete download of a
  `done:false` file is a complete copy of an unfinished run; the app shows it as such.
- At 0.5 s telemetry a 30-minute run is roughly 500 kB: about half a minute to a minute to
  download (to be measured).

### 11. Example

```
app  → {"t":"hello","id":1}
boat ← {"t":"ack","id":1,"cmd":"hello","ok":true}
boat ← {"t":"hello","proto":1,"fw":"boatlink-1.0","board":"nano_esp32","boat":"Sentinel","boot":40961,"up":312,"nonce":"9f3a61c07be24d18","key":true}
boat ← {"t":"tel","ms":312004,"clock":"boot","arm":"disarmed","mode":"idle","lat":null,"lon":null,"fix":false,"hdg":null,"spd":null,"bat":91,"route":null,"wp":-1,"smp":0,"sd":true}
boat ← {"t":"sensor",...}
boat ← {"t":"cal",...}
app  → {"t":"arm","id":2}
boat ← {"t":"ack","id":2,"cmd":"arm","ok":false,"why":"locked"}
app  → {"t":"auth","id":3,"mac":"ac48f70fd29a0003"}
boat ← {"t":"ack","id":3,"cmd":"auth","ok":true}
app  → {"t":"time","id":4,"utc":1796561315320}
boat ← {"t":"ack","id":4,"cmd":"time","ok":true}
app  → {"t":"route_begin","id":5,"route":"r12a84a1c","n":2,"len":200,"crc":"12a84a1c"}
boat ← {"t":"ack","id":5,"cmd":"route_begin","ok":true}
app  → {"t":"route_chunk","id":6,"i":0,"d":"{\"start\":[54.909889,9.782853],\"wp\":[[54.910302,9.781900],[54.910750,9.783120]],\"end\":[54.909950,9.783400],\"fence\":[[54.909500,9.781200],[54.911200,9.781200],[54"}
boat ← {"t":"ack","id":6,"cmd":"route_chunk","ok":true}
app  → {"t":"route_chunk","id":7,"i":1,"d":".911200,9.784100],[54.909500,9.784100]]}"}
boat ← {"t":"ack","id":7,"cmd":"route_chunk","ok":true}
app  → {"t":"route_end","id":8}
boat ← {"t":"ack","id":8,"cmd":"route_end","ok":true}
boat ← {"t":"event","ms":1796561316101,"what":"route_stored","text":"r12a84a1c"}
app  → {"t":"arm","id":9}
boat ← {"t":"ack","id":9,"cmd":"arm","ok":false,"why":"no_fix"}
app  → {"t":"arm","id":10,"no_fix_ok":true}            (the user ticked "Arm without GPS fix")
boat ← {"t":"ack","id":10,"cmd":"arm","ok":true}
boat ← {"t":"event","ms":1796561317002,"what":"armed","text":"no GPS fix"}
boat ← {"t":"tel",...,"arm":"armed","mode":"ready",...}
app  → {"t":"estop","id":11}
boat ← {"t":"ack","id":11,"cmd":"estop","ok":true}
boat ← {"t":"event","ms":1796561320450,"what":"estop"}
```

The route text in this example is 200 bytes with CRC `12a84a1c`: a test case for both sides.

### 12. BoatLink for the boat code (sketch)

The library's header is the final word on names; this is the shape.

```c
#include "BacteriaSensor.h"
#include "BoatLink.h"    // settings at the top: BOATLINK_NAME, BOATLINK_KEY, the SD card pins

void setup() {
    boatlink_begin();                        // also starts BacteriaSensor and the SD card
}

void loop() {
    boatlink_update();                       // EVERY loop: link, rules, run log, sensor (calls bacteria_update)

    if (gps_has_new_fix()) {
        boatlink_set_position(lat, lon, true);    // on a mission also checks the geofence
        boatlink_set_gps_time(gps_utc_ms);
    }
    boatlink_set_motion(heading_deg, speed_mps);
    boatlink_set_battery(battery_pct);

    if (!boatlink_may_drive()) {             // not on a mission (or E-stop, geofence, ...)
        motors_off();
        return;
    }
    if (!boatlink_sd_ok()) {                 // the card failed: our choice, e.g. go to the end
        // boatlink_set_target(boatlink_route()->n_wp);   or   boatlink_stop("no SD");
    }

    if (sampling) {                          // stand still while the sensor measures
        bacteria_result_t r;
        if (boatlink_sample_done(&r)) sampling = false;   // already sent and logged with the position
        return;
    }
    if (want_a_sample_here()) {              // the boat's own decision (e.g. its turbidity sensor)
        motors_off();
        sampling = boatlink_take_sample();   // false if the sensor is missing or busy
        return;
    }

    const boatlink_route_t *route = boatlink_route();   // start, wp[], n_wp, end, fence[], n_fence
    int target = boatlink_target();                     // 0 .. n_wp - 1 a waypoint, n_wp the end point
    drive_towards(target == route->n_wp ? route->end : route->wp[target]);
    if (reached(target)) {
        if (target == route->n_wp) boatlink_mission_done();   // disarms, closes the run
        else boatlink_set_target(target + 1);
    }
}
```

Also: `boatlink_mode()`, `boatlink_connected()`, `boatlink_stop("why")` (the boat's own stop:
switch, GPS lost, …), `boatlink_note("text")` (an event in the run log and the app). Rules
for the boat code: keep `loop()` fast (well under 50 ms; no blocking BacteriaSensor calls on a
mission), and turn the motors off the moment `boatlink_may_drive()` is false.


---

# Appendix C. Data files that come with this document

In the same folder (`docs/report/` of the companion app):

| File | Content |
|---|---|
| `rig_detect_results.csv` | Every `detect` message of every bench session (one row per run). Columns: session, PC time, sample label, bench protocol, firmware version, `final` (True for the last run of a test, i.e. the test's answer), the run's state / text / reason, all `why` fields (signals, thresholds, settings, light back, movement) and the votes. About 1 500 rows |
| `rig_test_runs.csv` | Every `test` message (one row per run) with the raw arrays: `dark1`, `blue`, `dark2`, `amber`, `diff_blue`, `diff_amber`, `net_*` (and `rise_*`, `spread_*` where the firmware sent them), 10 channels each (F1 … F8, Clear, NIR), with gain, LED duties and the saturation flag. About 2 600 rows: sample tests and calibration runs (column `kind`) |
| `SD logs/r261207_214046.jsonl` (repository root) | The run file from the SD card of the hardware test on 7 Dec (protocol v1 run format) |

The raw sources are in the two repositories: the bench session logs
(`Bacteria Sensor Test Rig/gui/logs/`) and the app's session logs (on the development PC in
`Documents\BoatCompanion\logs\`, not in git).
