/*
 * Unit tests of DemoNav (the simulated position of the bench demo), run on the PC:
 *   pio test -e native
 */
#include <math.h>
#include <unity.h>

#include "demo_nav.h"

static const nav_cfg_t CFG = { 3.0, 45.0, 2.0 };
#define LAT 54.9110
#define LON 9.7850

void setUp(void) {}
void tearDown(void) {}

/* Steps of 0.1 s until an event or max_s; returns the events, *t the time taken. */
static int run(nav_t *nav, double tlat, double tlon, double max_s, double every_m, double *t)
{
    double s = 0;
    int ev = 0;
    while (s < max_s && !ev) {
        ev = nav_step(nav, &CFG, tlat, tlon, 0.1, every_m);
        s += 0.1;
    }
    if (t) *t = s;
    return ev;
}

static void test_geometry(void)
{
    double lat, lon;
    nav_offset(LAT, LON, 90.0, 100.0, &lat, &lon);
    TEST_ASSERT_DOUBLE_WITHIN(0.01, 100.0, nav_distance_m(LAT, LON, lat, lon));
    TEST_ASSERT_DOUBLE_WITHIN(0.01, 90.0, nav_bearing_deg(LAT, LON, lat, lon));
    nav_offset(LAT, LON, 225.0, 50.0, &lat, &lon);
    TEST_ASSERT_DOUBLE_WITHIN(0.01, 225.0, nav_bearing_deg(LAT, LON, lat, lon));
}

static void test_turns_first_then_drives_at_constant_speed(void)
{
    nav_t nav = { 0 };
    nav_place(&nav, LAT, LON);   /* heading 0 (north) */
    double tlat, tlon;
    nav_offset(LAT, LON, 90.0, 30.0, &tlat, &tlon);   /* 30 m east: a 90 degree right turn */

    nav_step(&nav, &CFG, tlat, tlon, 0.1, 0);
    TEST_ASSERT_EQUAL(NAV_TURNING, nav.phase);
    TEST_ASSERT_EQUAL(1, nav.turn_dir);
    TEST_ASSERT_EQUAL_DOUBLE(0.0, nav.speed);
    TEST_ASSERT_DOUBLE_WITHIN(1e-6, LAT, nav.lat);   /* turning on the spot */

    double t;
    TEST_ASSERT_EQUAL(NAV_EV_REACHED, run(&nav, tlat, tlon, 60, 0, &t));
    /* about 2 s turning (90 deg at 45 deg/s) + 10 s driving (30 m at 3 m/s) */
    TEST_ASSERT_DOUBLE_WITHIN(0.4, 11.9, t);
    TEST_ASSERT_DOUBLE_WITHIN(0.01, 0.0, nav_distance_m(nav.lat, nav.lon, tlat, tlon));
    TEST_ASSERT_DOUBLE_WITHIN(0.5, 90.0, nav.heading);
}

static void test_turns_the_short_way(void)
{
    nav_t nav = { 0 };
    nav_place(&nav, LAT, LON);
    nav.heading = 10.0;
    double tlat, tlon;
    nav_offset(LAT, LON, 300.0, 20.0, &tlat, &tlon);   /* 70 degrees to the left */
    nav_step(&nav, &CFG, tlat, tlon, 0.1, 0);
    TEST_ASSERT_EQUAL(-1, nav.turn_dir);
    TEST_ASSERT_DOUBLE_WITHIN(1e-6, 5.5, nav.heading);
}

static void test_samples_every_n_metres_and_waits(void)
{
    nav_t nav = { 0 };
    nav_place(&nav, LAT, LON);
    double tlat, tlon;
    nav_offset(LAT, LON, 0.0, 100.0, &tlat, &tlon);   /* straight ahead */

    TEST_ASSERT_EQUAL(NAV_EV_SAMPLE, run(&nav, tlat, tlon, 60, 10.0, NULL));
    TEST_ASSERT_EQUAL(NAV_SAMPLING, nav.phase);
    TEST_ASSERT_DOUBLE_WITHIN(0.31, 10.0, nav_distance_m(LAT, LON, nav.lat, nav.lon));

    double lat = nav.lat;
    for (int i = 0; i < 50; i++) TEST_ASSERT_EQUAL(0, nav_step(&nav, &CFG, tlat, tlon, 0.1, 10.0));
    TEST_ASSERT_EQUAL_DOUBLE(lat, nav.lat);   /* stands still while sampling */
    TEST_ASSERT_EQUAL_DOUBLE(0.0, nav.speed);

    nav_sample_done(&nav);
    TEST_ASSERT_EQUAL(NAV_EV_SAMPLE, run(&nav, tlat, tlon, 60, 10.0, NULL));
    TEST_ASSERT_DOUBLE_WITHIN(0.61, 20.0, nav_distance_m(LAT, LON, nav.lat, nav.lon));
}

static void test_no_samples_when_off(void)
{
    nav_t nav = { 0 };
    nav_place(&nav, LAT, LON);
    double tlat, tlon;
    nav_offset(LAT, LON, 0.0, 50.0, &tlat, &tlon);
    TEST_ASSERT_EQUAL(NAV_EV_REACHED, run(&nav, tlat, tlon, 60, 0, NULL));
}

static void test_point_on_the_spot_is_reached_at_once(void)
{
    nav_t nav = { 0 };
    nav_place(&nav, LAT, LON);
    TEST_ASSERT_EQUAL(NAV_EV_REACHED, nav_step(&nav, &CFG, LAT, LON, 0.1, 0));
}

static void test_stop_and_jump(void)
{
    nav_t nav = { 0 };
    nav_place(&nav, LAT, LON);
    double tlat, tlon;
    nav_offset(LAT, LON, 0.0, 50.0, &tlat, &tlon);
    run(&nav, tlat, tlon, 3, 0, NULL);
    nav_stop(&nav);
    TEST_ASSERT_EQUAL(NAV_IDLE, nav.phase);
    TEST_ASSERT_EQUAL_DOUBLE(0.0, nav.speed);

    nav_jump(&nav, tlat, tlon);   /* off a mission: just moved */
    TEST_ASSERT_EQUAL(NAV_IDLE, nav.phase);
    TEST_ASSERT_EQUAL_DOUBLE(tlat, nav.lat);
    TEST_ASSERT_EQUAL(NAV_EV_REACHED, nav_step(&nav, &CFG, tlat, tlon, 0.1, 0));
}

int main(void)
{
    UNITY_BEGIN();
    RUN_TEST(test_geometry);
    RUN_TEST(test_turns_first_then_drives_at_constant_speed);
    RUN_TEST(test_turns_the_short_way);
    RUN_TEST(test_samples_every_n_metres_and_waits);
    RUN_TEST(test_no_samples_when_off);
    RUN_TEST(test_point_on_the_spot_is_reached_at_once);
    RUN_TEST(test_stop_and_jump);
    return UNITY_END();
}
