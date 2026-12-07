/*
 * boat_main.cpp - how the boat firmware uses BoatLink (an example, not compiled by itself).
 *
 * The functions marked "YOUR CODE" stand for the boat's own GPS, compass, motors and
 * navigation. BoatLink does the app, the rules, the route, the SD card log and the sensor.
 */
#include <Arduino.h>

#include "BacteriaSensor.h"
#include "BoatLink.h"

/* ---- YOUR CODE (stand-ins) ---- */
static bool gps_has_new_fix(double *lat, double *lon, uint64_t *utc_ms) { (void)lat; (void)lon; (void)utc_ms; return false; }
static int heading_deg(void) { return -1; }                 /* -1: unknown */
static float speed_mps(void) { return -1.0f; }
static int battery_pct(void) { return -1; }
static void motors_off(void) {}
static void drive_towards(boatlink_point_t p) { (void)p; }
static bool reached(boatlink_point_t p) { (void)p; return false; }
static bool want_a_sample_here(void) { return false; }      /* e.g. every 50 m, or turbidity */

static bool sampling = false;

void setup()
{
    Serial.begin(115200);
    boatlink_begin();   /* BacteriaSensor, SD card, route from flash, Bluetooth */
}

void loop()
{
    double lat, lon;
    uint64_t utc_ms;

    boatlink_update();   /* EVERY loop */

    if (gps_has_new_fix(&lat, &lon, &utc_ms)) {
        boatlink_set_position(lat, lon, true);   /* on a mission this also checks the geofence */
        boatlink_set_gps_time(utc_ms);
    }
    boatlink_set_motion(heading_deg(), speed_mps());
    boatlink_set_battery(battery_pct());

    if (!boatlink_may_drive()) {   /* not on a mission, E-stop, geofence, end point, ... */
        motors_off();
        return;
    }

    /* Our choice when the SD card fails on a mission: head straight for the end point. */
    static bool told = false;
    if (!boatlink_sd_ok() && !told) {
        boatlink_set_target(boatlink_route()->n_wp);
        boatlink_note("no SD card: heading for the end point");
        told = true;
    }

    /* Sampling: stand still until the sensor is done (2..17 s). */
    if (sampling) {
        bacteria_result_t r;
        motors_off();
        if (boatlink_sample_done(&r)) sampling = false;   /* already sent and logged */
        return;
    }
    if (want_a_sample_here()) {
        motors_off();
        sampling = boatlink_take_sample();   /* false if the sensor is missing or busy */
        return;
    }

    /* Follow the route: waypoints in order, then the end point. */
    const boatlink_route_t *route = boatlink_route();
    int target = boatlink_target();
    boatlink_point_t goal = (target == route->n_wp) ? route->end : route->wp[target];
    drive_towards(goal);
    if (reached(goal)) {
        if (target == route->n_wp) boatlink_mission_done();   /* disarms and closes the run */
        else boatlink_set_target(target + 1);
    }
}
