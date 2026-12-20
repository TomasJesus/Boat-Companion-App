/*
 * main.cpp - bench demo of the boat on the Arduino Nano ESP32 (boat propped up, no water).
 *
 * Everything is real (BoatLink, Bluetooth, SD card, bacteria sensor, motors, turbidity,
 * compass, IMU) except the position: the GPS is simulated (demo_nav). The boat is at the
 * route's start; on a mission it turns on the spot towards the next point, drives there at
 * 3 m/s, takes a sample every "smp_m" metres and stops at the end point. The real GPS is only
 * used for the time, when it has a fix. See README.md for the wiring.
 *
 * Buttons (to GND, internal pull-ups):
 *   D7  sample now          D8  skip to the next target     D9  stop switch
 *   A3  simulated GPS fix on / off                          A6  outside the geofence
 * Serial console (115200 baud, a letter + Enter): s n x g o as the buttons, ? status, h help.
 * Motor test: from the app (Boat settings, "Motor test"), one motor at a time while disarmed.
 */
#include <Arduino.h>
#include <LittleFS.h>
#include <math.h>

#include "BacteriaSensor.h"
#include "BoatLink.h"
#include "demo_nav.h"
#include "motors.h"
#include "sensors.h"

#define PIN_BTN_SAMPLE  D7
#define PIN_BTN_NEXT    D8
#define PIN_BTN_STOP    D9
#define PIN_BTN_FIX     A3
#define PIN_BTN_FENCE   A6

/* Where the boat is when no route is stored: SDU Sonderborg. */
#define HOME_LAT  54.9110
#define HOME_LON  9.7850

#define SPEED_MPS       3.0    /* top driving speed */
#define ACCEL_MPS2      1.0    /* speeding up / slowing down (0 -> 3 m/s in 3 s) */
#define TURN_DPS        20.0   /* turning on the spot, degrees per second */
#define HEADING_TOL     2.0    /* turned enough within this many degrees */
#define POS_EVERY_MS    200    /* simulated GPS position to BoatLink */
#define STATUS_EVERY_MS 2000   /* status line on Serial */
#define DEMO_NOTE_MS    2500   /* after connecting, then the "simulated GPS" note */
#define FENCE_OUT_M     20.0   /* "outside the geofence": this far beyond a corner */
#define TURB_EVERY_MS   1000   /* turbidity on Serial (not sent to the app) */

static const char DEMO_NOTE[] = "bench demo: simulated GPS position, 3 m/s";

static const nav_cfg_t nav_cfg = { SPEED_MPS, ACCEL_MPS2, TURN_DPS, HEADING_TOL };
static nav_t nav;
static bool sim_fix = true;          /* the simulated GPS has a fix (button A3) */
static bool sampling = false;        /* a sample started by us is running */
static bool outside = false;         /* moved outside the geofence (button A6) */
static char placed_route[17] = "";   /* route id the boat was last put at the start of */
static boatlink_mode_t last_mode = BOATLINK_IDLE;

/* ------------------------------------------------------------------ helpers */

static const char *const MODES[] = { "idle", "ready", "mission", "stopped" };
static const char *const PHASES[] = { "idle", "turning", "driving", "sampling" };

static boatlink_point_t target_point(const boatlink_route_t *r, int t)
{
    return t < r->n_wp ? r->wp[t] : r->end;
}

/* The boat back at the route's start (or home without a route), standing still. */
static void place_at_start(void)
{
    const boatlink_route_t *r = boatlink_route();
    if (r) {
        nav_place(&nav, BOATLINK_DEG(r->start.lat_e6), BOATLINK_DEG(r->start.lon_e6));
        strncpy(placed_route, r->id, sizeof(placed_route) - 1);
    } else {
        nav_place(&nav, HOME_LAT, HOME_LON);
        placed_route[0] = '\0';
    }
    outside = false;
}

/* ------------------------------------------------------------------ buttons */

typedef struct {
    int pin;
    bool down;            /* debounced state */
    uint32_t changed_ms;
} button_t;

static button_t buttons[] = {
    { PIN_BTN_SAMPLE, false, 0 }, { PIN_BTN_NEXT, false, 0 }, { PIN_BTN_STOP, false, 0 },
    { PIN_BTN_FIX, false, 0 },    { PIN_BTN_FENCE, false, 0 },
};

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

static void start_sample(void)
{
    if (sampling) {
        Serial.println("demo: a sample is already being taken");
        return;
    }
    sampling = boatlink_take_sample();
    if (sampling) {
        if (boatlink_may_drive()) nav_sample_now(&nav);   /* stand still until it is done */
        Serial.printf("demo: sample started at %.6f, %.6f (standing still)\n", nav.lat, nav.lon);
    } else {
        nav_sample_done(&nav);   /* cannot sample: drive on */
        Serial.println("demo: sample refused (sensor missing or busy), driving on");
    }
}

/* Target reached (driven there or skipped): the next one, or the end of the mission. */
static void target_reached(int t)
{
    const boatlink_route_t *r = boatlink_route();
    if (t >= r->n_wp) {
        boatlink_mission_done();
        Serial.println("demo: end point reached -> mission done (disarmed)");
    } else {
        boatlink_set_target(t + 1);
        Serial.printf("demo: waypoint %d reached, next target %d\n", t + 1, t + 2);
    }
}

static void skip_to_target(void)
{
    const boatlink_route_t *r = boatlink_route();
    int t = boatlink_target();
    if (!r || t < 0 || !boatlink_may_drive()) {
        Serial.println("demo: skip: not on a mission");
        return;
    }
    boatlink_point_t p = target_point(r, t);
    nav_jump(&nav, BOATLINK_DEG(p.lat_e6), BOATLINK_DEG(p.lon_e6));
    target_reached(t);
}

static void toggle_fix(void)
{
    sim_fix = !sim_fix;
    Serial.printf("demo: simulated GPS fix %s\n", sim_fix ? "ON" : "OFF");
    boatlink_set_position(nav.lat, nav.lon, sim_fix);
    if (!sim_fix && boatlink_may_drive()) {
        boatlink_stop("no GPS");   /* the boat cannot navigate without a fix */
        Serial.println("demo: fix lost on a mission -> stopped");
    }
}

/* Off a mission it toggles: outside, then back at the start. */
static void toggle_outside(void)
{
    if (outside && !boatlink_may_drive()) {
        place_at_start();
        Serial.println("demo: back at the start");
        return;
    }
    const boatlink_route_t *r = boatlink_route();
    double lat = nav.lat, lon = nav.lon;
    if (r && r->n_fence >= 3) {
        /* Corner 0 of the fence, pushed outwards (away from the fence's middle). */
        double clat = 0, clon = 0;
        for (int i = 0; i < r->n_fence; i++) {
            clat += BOATLINK_DEG(r->fence[i].lat_e6) / r->n_fence;
            clon += BOATLINK_DEG(r->fence[i].lon_e6) / r->n_fence;
        }
        double flat = BOATLINK_DEG(r->fence[0].lat_e6), flon = BOATLINK_DEG(r->fence[0].lon_e6);
        nav_offset(flat, flon, nav_bearing_deg(clat, clon, flat, flon), FENCE_OUT_M, &lat, &lon);
    } else {
        nav_offset(nav.lat, nav.lon, 0.0, 1000.0, &lat, &lon);   /* no fence: 1 km north */
    }
    nav_jump(&nav, lat, lon);
    outside = true;
    Serial.println("demo: moved outside the geofence");
    boatlink_set_position(nav.lat, nav.lon, sim_fix);   /* on a mission: the fence stop now */
}

/* Only while a serial monitor is open (Serial is false without one). */
static void print_turbidity(void)
{
    int raw, mv;
    sensors_read_turbidity(&raw, &mv);
    if (Serial) Serial.printf("demo: turbidity %d mV (raw %d)\n", mv, raw);
}

static void print_status(void)
{
    const boatlink_route_t *r = boatlink_route();
    const sensors_t *s = sensors();
    Serial.printf("demo: mode %s, app %s, SD %s, sensor %s, route %s, target %d | sim %.6f, %.6f hdg %.0f %s, fix %s | motors %s\n",
                  MODES[boatlink_mode()], boatlink_connected() ? "connected" : "-",
                  boatlink_sd_ok() ? "ok" : "MISSING", bacteria_sensor_found() ? "ok" : "MISSING",
                  r ? r->id : "none", boatlink_target(), nav.lat, nav.lon, nav.heading, PHASES[nav.phase],
                  sim_fix ? "on" : "OFF", motors_state());
    Serial.printf("      turbidity %d mV (raw %d) | compass %s %d %d %d | IMU %s acc %d %d %d gyr %d %d %d | GPS %lu lines, fix %s, pin %s\n",
                  s->turb_mv, s->turb_raw, s->compass_found ? "ok" : "MISSING", s->mag[0], s->mag[1], s->mag[2],
                  s->imu_found ? "ok" : "MISSING", s->acc[0], s->acc[1], s->acc[2], s->gyr[0], s->gyr[1], s->gyr[2],
                  (unsigned long)s->gps_lines, s->gps_fix ? "yes" : "no", s->gps_fix_pin ? "high" : "low");
    int test = boatlink_motor_test();
    Serial.printf("      settings: motor_pct %ld, turn_pct %ld, smp_m %ld%s\n", (long)boatlink_setting("motor_pct"),
                  (long)boatlink_setting("turn_pct"), (long)boatlink_setting("smp_m"),
                  test ? (test == 1 ? " | MOTOR TEST left" : " | MOTOR TEST right") : "");
}

static void print_help(void)
{
    Serial.println("demo: s sample, n next target, x stop switch, g GPS fix on/off, o outside fence, ? status");
}

static void console(void)
{
    while (Serial.available()) {
        switch ((char)Serial.read()) {
        case 's': start_sample(); break;
        case 'n': skip_to_target(); break;
        case 'x': boatlink_stop("switch"); break;
        case 'g': toggle_fix(); break;
        case 'o': toggle_outside(); break;
        case '?': print_status(); break;
        case 'h': print_help(); break;
        default: break;   /* Enter, spaces */
        }
    }
}

/* ------------------------------------------------------------------ the boat */

/* Mode changes: back to the start when armed, a note when a mission starts. */
static void follow_mode(void)
{
    boatlink_mode_t m = boatlink_mode();
    if (m == last_mode) return;
    if (m == BOATLINK_READY) place_at_start();   /* armed: "already at the start" */
    if (m == BOATLINK_MISSION) {
        boatlink_note(DEMO_NOTE);
        Serial.println("demo: mission started");
    }
    if (m != BOATLINK_MISSION) nav_stop(&nav);
    Serial.printf("demo: mode %s -> %s\n", MODES[last_mode], MODES[m]);
    last_mode = m;
}

/* One simulation step and the motors to match (ramped; stopped at once when not allowed). */
static void drive(double dt)
{
    int pct = (int)boatlink_setting("motor_pct");
    static int last_test = 0;
    int test = boatlink_motor_test();   /* BoatLink ends it (time, arm, E-stop, app gone) */
    if (test != last_test) {
        motors_stop();   /* the other motor off at once */
        Serial.printf("demo: motor test %s\n", test == 1 ? "LEFT" : test == 2 ? "RIGHT" : "off");
        last_test = test;
    }
    if (test) {
        motors_set(test == 1 ? pct : 0, test == 2 ? pct : 0);
        motors_update(dt);
        return;
    }
    const boatlink_route_t *r = boatlink_route();
    int t = boatlink_target();
    if (!boatlink_may_drive() || !r || t < 0) {
        motors_stop();
        return;
    }
    boatlink_point_t p = target_point(r, t);
    int ev = nav_step(&nav, &nav_cfg, BOATLINK_DEG(p.lat_e6), BOATLINK_DEG(p.lon_e6), dt,
                      (double)boatlink_setting("smp_m"));
    if (ev & NAV_EV_SAMPLE) {
        nav_sample_done(&nav);   /* start_sample() puts it back to sampling if it starts */
        start_sample();
    }
    if (ev & NAV_EV_REACHED) target_reached(t);

    if (!boatlink_may_drive()) {   /* the mission just ended */
        motors_stop();
        return;
    }
    int turn = (int)boatlink_setting("turn_pct");
    if (nav.phase == NAV_TURNING && nav.turn_dir != 0) {
        motors_set(nav.turn_dir * turn, -nav.turn_dir * turn);   /* right: left forward, right back */
    } else if (nav.phase == NAV_DRIVING) {
        int fwd = (int)lround(pct * nav.speed / SPEED_MPS);   /* follows the simulated speed */
        motors_set(fwd, fwd);
    } else {
        motors_set(0, 0);   /* sampling, or just arrived: ramp down */
    }
    motors_update(dt);
}

/* The Nano's boot code fades its RGB LED with analogWrite and keeps 3 of the ESP32-S3's 8 PWM
   channels. Motors (4) + sensor LEDs (2) need 6: give those 3 back, or the LED attached last
   (amber) gets no channel and never lights. */
static void free_rgb_pwm(void)
{
    const int pins[] = { LED_RED, LED_GREEN, LED_BLUE };
    for (int pin : pins) {
        ledcDetach(pin);
        pinMode(pin, OUTPUT);
        digitalWrite(pin, HIGH);   /* the RGB LED is on when LOW: off */
    }
}

/* Every motor and sensor LED pin must have a PWM channel (0 Hz: it has none). */
static void check_pwm(void)
{
    const int pins[] = { PIN_LEFT_FWD, PIN_LEFT_REV, PIN_RIGHT_FWD, PIN_RIGHT_REV,
                         BACTERIA_PIN_LED_BLUE, BACTERIA_PIN_LED_AMBER };
    for (int pin : pins) {
        if (ledcReadFreq(pin) == 0) Serial.printf("demo: WARNING pin %d has no PWM channel\n", pin);
    }
}

void setup()
{
    free_rgb_pwm();
    motors_begin();   /* the motor pins low before anything else */
    Serial.begin(115200);
    delay(500);   /* time to open the monitor */
    for (button_t &b : buttons) pinMode(b.pin, INPUT_PULLUP);
    Serial.println("\ndemo: BoatLink bench demo (Nano ESP32), simulated GPS. Type h for help.");

    /* Settings the app may change (Mission page, "Boat settings"). */
    boatlink_add_setting("motor_pct", MOTOR_MIN_PCT, 100, 50);   /* driving power */
    boatlink_add_setting("turn_pct", MOTOR_MIN_PCT, 100, 30);    /* turning on the spot */
    boatlink_add_setting("smp_m", 1, 500, 10);

    boatlink_allow_motor_test();   /* the app's Motor test buttons */
    Serial.println("demo: starting (the first start on a new board formats the flash: up to a minute)");
    boatlink_begin();   /* also BacteriaSensor (and I2C), the SD card and Bluetooth */
    /* Calibration and route live in flash (partition BOATLINK_FS_PARTITION); begin() is just
       true when it is already mounted. */
    Serial.printf("demo: flash storage (%s) %s\n", BOATLINK_FS_PARTITION,
                  LittleFS.begin(true, "/littlefs", 10, BOATLINK_FS_PARTITION) ? "ok" : "FAILED: calibration and route are not kept");
    sensors_begin();
    check_pwm();
    boatlink_set_battery(-1);   /* the battery is not measured */
    place_at_start();
    print_status();
}

void loop()
{
    static uint32_t last_ms = millis(), pos_ms = 0, status_ms = 0, turb_ms = 0, connected_ms = 0;
    static bool was_connected = false, demo_note_due = false;
    uint32_t now = millis();
    double dt = (now - last_ms) / 1000.0;
    last_ms = now;
    if (dt > 0.2) dt = 0.2;   /* a slow loop (SD card) must not make the boat jump */

    boatlink_update();   /* every loop */
    sensors_update();
    console();

    uint64_t utc;
    if (sensors_take_gps_time(&utc)) boatlink_set_gps_time(utc);   /* only with a real fix */

    /* A new route (only possible while not on a mission): the boat is at its start. */
    const boatlink_route_t *r = boatlink_route();
    if (r && strcmp(r->id, placed_route) != 0 && !boatlink_armed()) place_at_start();

    follow_mode();

    if (pressed(&buttons[0])) start_sample();
    if (pressed(&buttons[1])) skip_to_target();
    if (pressed(&buttons[2])) boatlink_stop("switch");
    if (pressed(&buttons[3])) toggle_fix();
    if (pressed(&buttons[4])) toggle_outside();

    if (sampling) {
        bacteria_result_t res;
        if (boatlink_sample_done(&res)) {   /* already sent to the app and logged */
            sampling = false;
            nav_sample_done(&nav);
            Serial.printf("demo: sample done: %s\n", res.text ? res.text : "");
        }
    }

    drive(dt);

    if (now - pos_ms >= POS_EVERY_MS) {
        pos_ms = now;
        boatlink_set_position(nav.lat, nav.lon, sim_fix);
        boatlink_set_motion((int)lround(nav.heading) % 360, (float)nav.speed);
    }

    /* The "simulated GPS" note shortly after the app connects (after its hello). */
    bool connected = boatlink_connected();
    if (connected && !was_connected) {
        connected_ms = now;
        demo_note_due = true;
    }
    was_connected = connected;
    if (demo_note_due && connected && now - connected_ms >= DEMO_NOTE_MS) {
        demo_note_due = false;
        boatlink_note(DEMO_NOTE);
    }

    if (now - turb_ms >= TURB_EVERY_MS) {
        turb_ms = now;
        print_turbidity();
    }

    if (now - status_ms >= STATUS_EVERY_MS) {
        status_ms = now;
        print_status();
    }
}
