/*
 * demo_nav.c - the simulated boat position for the bench demo. See demo_nav.h.
 */
#include "demo_nav.h"

#include <math.h>

#define EARTH_R  6371000.0
#define DEG      (3.14159265358979323846 / 180.0)

/* ------------------------------------------------------------------ geometry */

/* Metres east (x) and north (y) of point 1 to point 2, on a flat local map. */
static void local_xy(double lat1, double lon1, double lat2, double lon2, double *x, double *y)
{
    *x = (lon2 - lon1) * DEG * EARTH_R * cos(lat1 * DEG);
    *y = (lat2 - lat1) * DEG * EARTH_R;
}

double nav_distance_m(double lat1, double lon1, double lat2, double lon2)
{
    double x, y;
    local_xy(lat1, lon1, lat2, lon2, &x, &y);
    return sqrt(x * x + y * y);
}

double nav_bearing_deg(double lat1, double lon1, double lat2, double lon2)
{
    double x, y;
    local_xy(lat1, lon1, lat2, lon2, &x, &y);
    double b = atan2(x, y) / DEG;
    return b < 0 ? b + 360.0 : b;
}

void nav_offset(double lat, double lon, double bearing_deg, double metres, double *out_lat, double *out_lon)
{
    double b = bearing_deg * DEG;
    *out_lat = lat + metres * cos(b) / EARTH_R / DEG;
    *out_lon = lon + metres * sin(b) / (EARTH_R * cos(lat * DEG)) / DEG;
}

/* The shortest turn from heading a to b: -180 < result <= 180, positive = clockwise. */
static double turn_to(double a, double b)
{
    double d = fmod(b - a, 360.0);
    if (d <= -180.0) d += 360.0;
    if (d > 180.0) d -= 360.0;
    return d;
}

/* ------------------------------------------------------------------ the boat */

void nav_place(nav_t *nav, double lat, double lon)
{
    nav->lat = lat;
    nav->lon = lon;
    nav_stop(nav);
    nav->since_sample_m = 0.0;
}

void nav_jump(nav_t *nav, double lat, double lon)
{
    nav->lat = lat;
    nav->lon = lon;
    if (nav->phase != NAV_IDLE && nav->phase != NAV_SAMPLING) nav->phase = NAV_TURNING;
}

void nav_stop(nav_t *nav)
{
    nav->phase = NAV_IDLE;
    nav->turn_dir = 0;
    nav->speed = 0.0;
}

void nav_sample_now(nav_t *nav)
{
    nav->phase = NAV_SAMPLING;
    nav->turn_dir = 0;
    nav->speed = 0.0;
    nav->since_sample_m = 0.0;
}

void nav_sample_done(nav_t *nav)
{
    if (nav->phase == NAV_SAMPLING) nav->phase = NAV_TURNING;
}

int nav_step(nav_t *nav, const nav_cfg_t *cfg, double tlat, double tlon, double dt, double sample_every_m)
{
    int ev = 0;
    nav->turn_dir = 0;
    if (nav->phase != NAV_DRIVING) nav->speed = 0.0;
    if (nav->phase == NAV_SAMPLING || dt <= 0.0) return 0;
    if (nav->phase == NAV_IDLE) nav->phase = NAV_TURNING;   /* a mission (re)started */

    double dist = nav_distance_m(nav->lat, nav->lon, tlat, tlon);
    if (dist < 0.01) {   /* already there (e.g. two points in the same place) */
        nav->lat = tlat;
        nav->lon = tlon;
        nav->speed = 0.0;
        nav->phase = NAV_TURNING;
        return NAV_EV_REACHED;
    }
    double want = nav_bearing_deg(nav->lat, nav->lon, tlat, tlon);

    if (nav->phase == NAV_TURNING) {
        double d = turn_to(nav->heading, want);
        double step = cfg->turn_dps * dt;
        if (fabs(d) <= cfg->heading_tol_deg || fabs(d) <= step) {
            nav->heading = want;
            nav->phase = NAV_DRIVING;   /* drives from the next step */
        } else {
            nav->turn_dir = d > 0 ? 1 : -1;
            nav->heading = fmod(nav->heading + nav->turn_dir * step + 360.0, 360.0);
        }
        return 0;
    }

    /* Driving: straight at the target (the heading follows it, so no drift). Speed up to the
       top speed, and slow down in time to stop at the point or the next sample (v = sqrt(2 a d)). */
    double v = cfg->speed_mps;
    if (cfg->accel_mps2 > 0.0) {
        double stop_m = dist;
        if (sample_every_m > 0.0 && sample_every_m - nav->since_sample_m < stop_m)
            stop_m = fmax(sample_every_m - nav->since_sample_m, 0.0);
        v = nav->speed + cfg->accel_mps2 * dt;
        double v_stop = sqrt(2.0 * cfg->accel_mps2 * stop_m);
        if (v > v_stop) v = v_stop;
        if (v > cfg->speed_mps) v = cfg->speed_mps;
        if (v < 0.05) v = 0.05;   /* creep the last centimetres */
    }
    double move = v * dt;
    nav->heading = want;
    nav->speed = v;
    if (move >= dist) {
        nav->lat = tlat;
        nav->lon = tlon;
        nav->speed = 0.0;
        nav->since_sample_m += dist;
        nav->phase = NAV_TURNING;
        ev |= NAV_EV_REACHED;
    } else {
        nav_offset(nav->lat, nav->lon, want, move, &nav->lat, &nav->lon);
        nav->since_sample_m += move;
    }
    if (sample_every_m > 0.0 && nav->since_sample_m >= sample_every_m) {
        nav_sample_now(nav);
        ev |= NAV_EV_SAMPLE;
    }
    return ev;
}
