/*
 * ===========================================================================================
 *  BoatLink.h  -  the boat's link to the companion app (Bluetooth LE)
 *  THIS IS THE ONLY FILE YOU NEED. Include it in main.cpp:   #include "BoatLink.h"
 * ===========================================================================================
 *
 * What it does: talks to the companion app over Bluetooth LE (protocol v1, docs/PROTOCOL.md),
 * keeps the safety rules (arm / start / disarm / E-stop), stores the route, records every
 * mission on the SD card and runs the bacteria sensor (BacteriaSensor) for the app.
 * Your boat code drives the boat, decides where to sample and tells BoatLink where it is.
 *
 * QUICK START:
 *
 *     void setup() {
 *         boatlink_begin();                        // also starts BacteriaSensor and the SD card
 *     }
 *     void loop() {
 *         boatlink_update();                       // EVERY loop, keep loop() fast (< 50 ms)
 *
 *         if (gps_has_new_fix()) boatlink_set_position(lat, lon, true);
 *         boatlink_set_motion(heading_deg, speed_mps);
 *         boatlink_set_battery(battery_pct);
 *
 *         if (!boatlink_may_drive()) {             // not on a mission, E-stop, geofence, ...
 *             motors_off();
 *             return;
 *         }
 *         const boatlink_route_t *route = boatlink_route();
 *         int target = boatlink_target();          // 0 .. n_wp-1 a waypoint, n_wp the end point
 *         ... drive towards it; when reached:
 *             if (target == route->n_wp) boatlink_mission_done();
 *             else boatlink_set_target(target + 1);
 *     }
 *
 * THE RULES (BoatLink keeps them, your code only has to obey boatlink_may_drive()):
 *   - The boat starts up disarmed and may only drive in mode MISSION.
 *   - Only the app arms and starts. Losing Bluetooth changes nothing: a mission goes on.
 *   - E-stop works at any time, also without the key, and is handled the moment it arrives.
 *   - No SD card, no mission (the card holds the only complete record of a run).
 *
 * See README.md and examples/boat_main.cpp.
 */
#ifndef BOAT_LINK_H
#define BOAT_LINK_H

#include <stdbool.h>
#include <stdint.h>

#include "BacteriaSensor.h"

/* ===========================================================================================
 *  1. SETTINGS  -  edit these for your boat and board
 * ===========================================================================================
 * Defaults: ESP32-S3-DevKitC wired as in docs/PROTOCOL.md section 10.1 (SD card on GPIO39-42).
 * (#ifndef only lets platformio.ini override a value; just change the value after #define.)
 */

#ifndef BOATLINK_NAME
#define BOATLINK_NAME        "Sentinel"   /* Bluetooth name the app looks for */
#endif

#ifndef BOATLINK_KEY
#define BOATLINK_KEY         "SPRO3G11D"  /* shared key (PROTOCOL.md 4); "" = no key (bench) */
#endif

#ifndef BOATLINK_SD_CS
#define BOATLINK_SD_CS       39           /* SD card module: chip select */
#endif
#ifndef BOATLINK_SD_MOSI
#define BOATLINK_SD_MOSI     40
#endif
#ifndef BOATLINK_SD_SCK
#define BOATLINK_SD_SCK      41           /* the module's CLK pin */
#endif
#ifndef BOATLINK_SD_MISO
#define BOATLINK_SD_MISO     42
#endif
#ifndef BOATLINK_SD_FREQ_HZ
#define BOATLINK_SD_FREQ_HZ  4000000      /* SPI clock; 4 MHz is plenty and safe on jumper wires */
#endif

#ifndef BOATLINK_FS_PARTITION             /* flash partition for the route (LittleFS); the same */
#if defined(ARDUINO_NANO_ESP32)           /* as BacteriaSensor's BACTERIA_FS_PARTITION */
#define BOATLINK_FS_PARTITION "ffat"      /* the Nano ESP32's table has no "spiffs" */
#else
#define BOATLINK_FS_PARTITION "spiffs"
#endif
#endif

#ifndef BOATLINK_BOARD_NAME
#define BOATLINK_BOARD_NAME  "esp32s3_devkitc"  /* sent to the app in "hello" */
#endif

#ifndef BOATLINK_DEBUG
#define BOATLINK_DEBUG       1            /* 1: print every line to and from the app on Serial */
#endif

/* ===========================================================================================
 *  2. FIXED SETTINGS  -  normally leave these alone
 * =========================================================================================== */

#define BOATLINK_FW            "boatlink-1.2"
#define BOATLINK_PROTO         1
#define BOATLINK_TEL_MS        500     /* telemetry period (PROTOCOL.md 6.1) */
#define BOATLINK_SETTINGS_MAX  8       /* boat settings the app may change (PROTOCOL.md 5.4) */
#define BOATLINK_SETTING_NAME  12      /* longest setting name */
#define BOATLINK_MTEST_MS      20000   /* a motor test ends this long after the last m_test */
#define BOATLINK_FIX_LOST_MS   3000    /* no boatlink_set_position(..., true) for this long: no fix */

#ifdef __cplusplus
extern "C" {
#endif

/* ===========================================================================================
 *  3. TYPES
 * =========================================================================================== */

typedef enum {
    BOATLINK_IDLE = 0,   /* disarmed: start-up, after disarm, after the end point */
    BOATLINK_READY,      /* armed, waiting for the app's start */
    BOATLINK_MISSION,    /* armed and following the route: the ONLY mode that may drive */
    BOATLINK_STOPPED     /* disarmed after E-stop, the geofence or boatlink_stop() */
} boatlink_mode_t;

/* A point in millionths of a degree (54.909889 -> 54909889). BOATLINK_DEG() gives degrees. */
typedef struct {
    int32_t lat_e6;
    int32_t lon_e6;
} boatlink_point_t;

#define BOATLINK_DEG(e6) ((double)(e6) / 1000000.0)

/* The stored route (PROTOCOL.md 8). Valid until the next route upload. */
typedef struct {
    char id[17];                    /* "r" + CRC, e.g. "r12a84a1c" */
    boatlink_point_t start;         /* where the boat is launched (for the record, not a target) */
    boatlink_point_t end;           /* the last target */
    const boatlink_point_t *wp;     /* waypoints in order (may be none) */
    int n_wp;
    const boatlink_point_t *fence;  /* geofence corners (at least 3), the polygon closes itself */
    int n_fence;
} boatlink_route_t;

/* ===========================================================================================
 *  4. FUNCTIONS
 * =========================================================================================== */

/* ---- Start-up and the loop ---- */

/* Call once in setup(). Starts BacteriaSensor, Bluetooth (advertises BOATLINK_NAME), the SD
   card and loads the stored route from flash. The boat starts up disarmed (IDLE).
   Returns false if Bluetooth could not start (see the Serial output). */
bool boatlink_begin(void);

/* Call in EVERY loop(). Handles the app's commands, telemetry, the run log on the SD card and
   the bacteria sensor (it calls bacteria_update() for you). Never waits. */
void boatlink_update(void);

/* ---- What your boat code tells BoatLink ---- */

/* Every new GPS position. fix = true for a current GPS fix. On a mission a position with a
   fix outside the geofence stops the boat (event "fence"). */
void boatlink_set_position(double lat, double lon, bool fix);

/* GPS time (milliseconds since 1970, UTC). GPS time wins over the app's time. */
void boatlink_set_gps_time(uint64_t utc_ms);

/* Heading in whole degrees (0 = north) and speed in m/s; negative = unknown. */
void boatlink_set_motion(int heading_deg, float speed_mps);

/* Battery in percent; negative = unknown. */
void boatlink_set_battery(int percent);

/* ---- Driving ---- */

/* True only on a mission. Check it EVERY loop and turn the motors off when it is false. */
bool boatlink_may_drive(void);

/* The stored route, or NULL when there is none. */
const boatlink_route_t *boatlink_route(void);

/* Next target on a mission: 0 .. n_wp-1 a waypoint, n_wp the end point; -1 off a mission. */
int boatlink_target(void);

/* Set the next target (on a mission): target + 1 when one is reached, n_wp to head for the end. */
void boatlink_set_target(int target);

/* The end point is reached: disarms (IDLE) and closes the run (event "mission_done"). */
void boatlink_mission_done(void);

/* The boat code's own stop (a switch, GPS lost, no SD card, ...): STOPPED, event "stopped".
   why: a short reason, e.g. "switch" or "no GPS". */
void boatlink_stop(const char *why);

/* ---- Sampling (the boat code decides where) ---- */

/* Start a bacteria test here (stand still until it is done). False if the sensor is missing
   or busy. The result is sent to the app and logged with the position by BoatLink. */
bool boatlink_take_sample(void);

/* True (once) when the test started by boatlink_take_sample() is done; copies its result. */
bool boatlink_sample_done(bacteria_result_t *result);

/* ---- Status ---- */

boatlink_mode_t boatlink_mode(void);
bool boatlink_armed(void);          /* READY or MISSION */
bool boatlink_connected(void);      /* an app is connected over Bluetooth */
bool boatlink_sd_ok(void);          /* the SD card works */

/* A note for the app and the run log (event "note"), e.g. "no SD card: heading for the end". */
void boatlink_note(const char *text);

/* Protocol time: ms since 1970 UTC once known (GPS or the app), else ms since start-up. */
uint64_t boatlink_time_ms(void);

/* ---- Boat settings the app may change (PROTOCOL.md 5.4) ---- */

/* Declare a setting (normally in setup()), e.g. boatlink_add_setting("motor_pct", 0, 100, 50).
   Name: 1-12 of a-z 0-9 _, ending in its unit (_pct, _m, _s). Whole numbers, min..max.
   At most BOATLINK_SETTINGS_MAX. Kept until restart. False if the name or values are bad. */
bool boatlink_add_setting(const char *name, int32_t min, int32_t max, int32_t value);

/* The setting's current value (the app may change it at any time, also on a mission);
   0 for an unknown name. Read it where you use it. */
int32_t boatlink_setting(const char *name);

/* ---- Motor test from the app (m_test, PROTOCOL.md 5.5) ---- */

/* Offer the motor test (in setup()). Without it the app's m_test is refused as "unknown". */
void boatlink_allow_motor_test(void);

/* The motor the app wants to test now: 0 none, 1 left, 2 right. Run only that one, at a
   gentle power. Always 0 while armed; BoatLink ends the test after BOATLINK_MTEST_MS, on any
   mode change, E-stop or when the app disconnects. */
int boatlink_motor_test(void);

#ifdef __cplusplus
}
#endif

#endif /* BOAT_LINK_H */
