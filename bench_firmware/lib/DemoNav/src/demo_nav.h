/*
 * demo_nav.h - the simulated boat position for the bench demo (no real GPS, no water).
 *
 * The boat "is" at a point and drives to targets like a differential-steered boat:
 * stop at a point, turn on the spot towards the next one, speed up, drive straight, slow down
 * to stop at the point.
 * Every `sample_every_m` metres driven it asks for a sample and waits until told it is done.
 *
 * Plain C, no board calls: the PC unit tests (pio test -e native) run this exact file.
 * A starting point for real navigation: replace the simulated position with the GPS and the
 * simulated heading with the compass, keep the same phases.
 */
#ifndef DEMO_NAV_H
#define DEMO_NAV_H

#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    NAV_IDLE = 0,    /* not driving (not on a mission) */
    NAV_TURNING,     /* turning on the spot towards the target */
    NAV_DRIVING,     /* driving straight towards the target */
    NAV_SAMPLING     /* standing still until nav_sample_done() */
} nav_phase_t;

typedef struct {
    double speed_mps;        /* top driving speed, e.g. 3.0 */
    double accel_mps2;       /* speeding up and slowing down, m/s^2 (<= 0: at once) */
    double turn_dps;         /* turning rate on the spot, degrees per second */
    double heading_tol_deg;  /* turned "enough" within this many degrees */
} nav_cfg_t;

typedef struct {
    double lat, lon;         /* simulated position, WGS84 degrees */
    double heading;          /* degrees, 0 = north, clockwise, 0 .. <360 */
    nav_phase_t phase;
    int turn_dir;            /* while turning: +1 clockwise (right), -1 anticlockwise (left) */
    double speed;            /* m/s now (0 unless driving) */
    double since_sample_m;   /* metres driven since the last sample */
} nav_t;

/* What nav_step() reports (bits). */
#define NAV_EV_REACHED  1    /* the target is reached: set the next one (or the mission is done) */
#define NAV_EV_SAMPLE   2    /* take a sample now: standing still until nav_sample_done() */

/* Put the boat at a point (e.g. the route's start), not driving. Heading is kept. */
void nav_place(nav_t *nav, double lat, double lon);

/* Move to a point at once (a button: "skip to the target", "outside the geofence"),
   then turn towards the next target. */
void nav_jump(nav_t *nav, double lat, double lon);

/* Stop driving (mission over, E-stop, ...). Position and heading are kept. */
void nav_stop(nav_t *nav);

/* One step of dt seconds towards the target (tlat, tlon). sample_every_m <= 0: no samples.
   Returns NAV_EV_* bits. */
int nav_step(nav_t *nav, const nav_cfg_t *cfg, double tlat, double tlon, double dt, double sample_every_m);

/* Ask for a sample now (a button), whatever the distance. */
void nav_sample_now(nav_t *nav);

/* The sample is done (or could not start): turn towards the target and drive on. */
void nav_sample_done(nav_t *nav);

/* Geometry (flat earth: fine over a lake). Metres, degrees. */
double nav_distance_m(double lat1, double lon1, double lat2, double lon2);
double nav_bearing_deg(double lat1, double lon1, double lat2, double lon2);
void nav_offset(double lat, double lon, double bearing_deg, double metres, double *out_lat, double *out_lon);

#ifdef __cplusplus
}
#endif

#endif /* DEMO_NAV_H */
