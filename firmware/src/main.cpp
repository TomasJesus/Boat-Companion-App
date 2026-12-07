/*
 * main.cpp - bench test "boat" for BoatLink on the ESP32-S3-DevKitC (milestones M10 / M11).
 *
 * No motors, no GPS: this sketch stands in for the boat code so the app <-> boat link can be
 * tested over Bluetooth LE with the real SD card and bacteria sensor. USB only powers the
 * board (and gives the 5 V for the LEDs) and shows debug output; the app talks over Bluetooth.
 *
 * Buttons (to GND, internal pull-ups):
 *   GPIO 6   take a sample here (like the boat deciding to sample)
 *   GPIO 7   "target reached": next waypoint, or the end point -> mission done
 *   GPIO 15  the boat's own stop switch -> boatlink_stop("switch")
 *
 * Serial console (115200 baud, type a letter + Enter):
 *   g  fake GPS fix on / off (a position at the route's start, moved to each target reached)
 *   o  put the fake position outside the geofence (tests the "fence" stop)
 *   s  sample   n  next target   x  stop switch   m  note   ?  status
 */
#include <Arduino.h>

#include "BacteriaSensor.h"
#include "BoatLink.h"

#define PIN_BTN_SAMPLE  6
#define PIN_BTN_NEXT    7
#define PIN_BTN_STOP    15

/* Where the fake GPS is when no route is stored: SDU Sonderborg. */
#define HOME_LAT 54.9110
#define HOME_LON 9.7850

static bool fake_gps = false;
static double fake_lat = HOME_LAT, fake_lon = HOME_LON;
static bool sampling = false;
static bool was_driving = false;

/* ------------------------------------------------------------------ buttons */

typedef struct {
    int pin;
    bool down;            /* debounced state */
    uint32_t changed_ms;
} button_t;

static button_t buttons[] = { { PIN_BTN_SAMPLE, false, 0 }, { PIN_BTN_NEXT, false, 0 }, { PIN_BTN_STOP, false, 0 } };

/* True once per press (debounced 30 ms). */
static bool pressed(button_t *b)
{
    bool down = digitalRead(b->pin) == LOW;
    uint32_t now = millis();
    if (down != b->down && now - b->changed_ms > 30) {
        b->down = down;
        b->changed_ms = now;
        return down;
    }
    return false;
}

/* ------------------------------------------------------------------ actions */

static void move_fake_to_target(int target)
{
    const boatlink_route_t *r = boatlink_route();
    if (!r) return;
    boatlink_point_t p = (target >= r->n_wp) ? r->end : r->wp[target];
    fake_lat = BOATLINK_DEG(p.lat_e6);
    fake_lon = BOATLINK_DEG(p.lon_e6);
}

static void take_sample(void)
{
    if (sampling) {
        Serial.println("main: a sample is already being taken");
        return;
    }
    sampling = boatlink_take_sample();
    Serial.println(sampling ? "main: sample started (stand still)" : "main: sample refused (sensor missing or busy)");
}

static void next_target(void)
{
    const boatlink_route_t *r = boatlink_route();
    int t = boatlink_target();
    if (!r || t < 0) {
        Serial.println("main: not on a mission");
        return;
    }
    if (fake_gps) move_fake_to_target(t);   /* "arrived": the fake GPS is now there */
    if (t >= r->n_wp) {
        boatlink_mission_done();
        Serial.println("main: end point reached -> mission done");
    } else {
        boatlink_set_target(t + 1);
        Serial.printf("main: waypoint %d reached, next target %d\n", t, t + 1);
    }
}

static void print_status(void)
{
    static const char *const MODES[] = { "idle", "ready", "mission", "stopped" };
    const boatlink_route_t *r = boatlink_route();
    Serial.printf("main: mode %s, app %s, SD %s, sensor %s, route %s (%d wp), target %d, fake GPS %s\n",
                  MODES[boatlink_mode()], boatlink_connected() ? "connected" : "not connected",
                  boatlink_sd_ok() ? "ok" : "MISSING", bacteria_sensor_found() ? "ok" : "MISSING",
                  r ? r->id : "none", r ? r->n_wp : 0, boatlink_target(), fake_gps ? "on" : "off");
}

static void console(void)
{
    while (Serial.available()) {
        char c = (char)Serial.read();
        switch (c) {
        case 'g':
            fake_gps = !fake_gps;
            if (fake_gps && boatlink_route()) {
                fake_lat = BOATLINK_DEG(boatlink_route()->start.lat_e6);
                fake_lon = BOATLINK_DEG(boatlink_route()->start.lon_e6);
            }
            Serial.printf("main: fake GPS %s\n", fake_gps ? "on" : "off");
            break;
        case 'o':
            fake_lat += 0.01;   /* ~1 km north: outside any lake-sized geofence */
            Serial.println("main: fake position moved outside the geofence");
            break;
        case 's': take_sample(); break;
        case 'n': next_target(); break;
        case 'x': boatlink_stop("switch"); break;
        case 'm': boatlink_note("note from the bench console"); break;
        case '?': print_status(); break;
        default: break;   /* Enter, spaces */
        }
    }
}

/* ------------------------------------------------------------------ setup / loop */

void setup()
{
    Serial.begin(115200);
    delay(500);   /* time to open the monitor */
    for (button_t &b : buttons) pinMode(b.pin, INPUT_PULLUP);
    Serial.println("\nmain: BoatLink bench test (ESP32-S3-DevKitC). Type ? for the status.");
    boatlink_begin();   /* also BacteriaSensor, the SD card and Bluetooth */
    print_status();
}

void loop()
{
    static uint32_t last_gps_ms = 0;
    boatlink_update();   /* every loop */
    console();

    /* A fake GPS fix once per second (a real boat: every new fix from its GPS). */
    if (fake_gps && millis() - last_gps_ms >= 1000) {
        last_gps_ms = millis();
        boatlink_set_position(fake_lat, fake_lon, true);
    }
    boatlink_set_motion(-1, -1.0f);   /* no compass / speed on the bench: unknown */
    boatlink_set_battery(-1);         /* no battery measurement: unknown */

    if (pressed(&buttons[0])) take_sample();
    if (pressed(&buttons[1])) next_target();
    if (pressed(&buttons[2])) boatlink_stop("switch");

    if (sampling) {
        bacteria_result_t r;
        if (boatlink_sample_done(&r)) {   /* already sent to the app and logged */
            sampling = false;
            Serial.printf("main: sample done: %s\n", r.text ? r.text : "");
        }
    }

    /* The motors would follow this; here it is only printed when it changes. */
    bool drive = boatlink_may_drive();
    if (drive != was_driving) {
        was_driving = drive;
        Serial.println(drive ? "main: MOTORS ON (mission)" : "main: MOTORS OFF");
    }
}
