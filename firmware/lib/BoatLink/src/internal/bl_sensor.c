/*
 * bl_sensor.c - BacteriaSensor for the app (PROTOCOL.md 9).
 * BoatLink only passes the library's results on; it never judges sensor data itself.
 */
#include "bl_sensor.h"

#include <string.h>

#include "bl_core.h"
#include "bl_hw.h"
#include "bl_json.h"

#define STATUS_EVERY_MS   250   /* look for a changed "sensor" message this often */
#define READING_GAP_MS    250   /* at most 4 "reading" messages per second */
#define CALPT_EVERY_MS    100   /* s_get: about 10 calibration points per second */
#define CALPT_COUNT       (2 * BACTERIA_NUM_GAINS * BACTERIA_NUM_POWERS)   /* 220 */
#define TEXT_MAX          40

static const char *const LED_NAMES[] = { "off", "blue", "amber" };

static char last_status[256];
static uint64_t next_status_ms, last_reading_ms;
static bool reading_sent = false;
static uint32_t samples = 0;            /* sample number since start-up */

static struct {                         /* s_get: calibration points going out */
    bool on;
    int k;
    uint64_t next_ms;
} calpt;

static struct {                         /* the boat code's own test */
    bool running, ready;
    bacteria_result_t result;
} own;

const char *bl_says(bacteria_answer_t answer, bool other_algae, bool is_sample)
{
    switch (answer) {
    case BACTERIA_CYANO_FOUND: return "cyano";
    case BACTERIA_NO_CYANO:    return (is_sample && other_algae) ? "algae" : "clear";
    case BACTERIA_UNCERTAIN:   return "uncertain";
    default:                   return is_sample ? "uncertain" : "none";
    }
}

static const char *led_name(bacteria_led_t led)
{
    return (led >= BACTERIA_LED_OFF && led <= BACTERIA_LED_AMBER) ? LED_NAMES[led] : "off";
}

/* ------------------------------------------------------------------ messages */

static const char *status_line(char *buf, size_t cap)
{
    bacteria_status_t s;
    bl_w_t w;
    bacteria_get_status(&s);
    bl_w_begin(&w, buf, cap, "sensor");
    bl_w_bool(&w, "found", s.sensor_found);
    bl_w_bool(&w, "busy", s.busy);
    bl_w_bool(&w, "testing", s.testing);
    bl_w_bool(&w, "calibrating", s.calibrating);
    bl_w_int(&w, "cal_pct", s.calibration_progress);
    bl_w_bool(&w, "cal_stored", s.calibration_stored);
    bl_w_bool(&w, "cal_ok", s.calibration_covers);
    bl_w_str(&w, "led", led_name(s.led));
    bl_w_int(&w, "led_pct", s.led == BACTERIA_LED_OFF ? 0 : s.led_power_pct);
    bl_w_int(&w, "gain", s.gain_index);
    bl_w_int(&w, "pct", s.test_power_pct);
    bl_w_int(&w, "fs", s.full_scale);
    return bl_w_end(&w);
}

static void send_status(void)
{
    if (status_line(last_status, sizeof(last_status))) bl_send(last_status);
}

/* One row of the calibration grid: 10 letters, "----------" when empty. */
static void grid_rows(bl_w_t *w, const char *key, char rows[BACTERIA_NUM_GAINS][BACTERIA_NUM_POWERS + 1])
{
    bl_w_raw(w, key, "[");
    for (int g = 0; g < BACTERIA_NUM_GAINS; g++) {
        if (g) bl_w_text(w, ",");
        bl_w_str(w, NULL, strlen(rows[g]) == BACTERIA_NUM_POWERS ? rows[g] : "----------");
    }
    bl_w_text(w, "]");
}

/* ok: -1 leave it out, else whether a calibration that just ended passed. */
static void send_cal(int ok)
{
    static bacteria_cal_summary_t s;    /* ~250 bytes: kept off the stack */
    char buf[BL_LINE_BUF];
    bl_w_t w;
    bacteria_get_calibration_summary(&s);
    bl_w_begin(&w, buf, sizeof(buf), "cal");
    bl_w_bool(&w, "stored", s.stored);
    if (ok >= 0) bl_w_bool(&w, "ok", ok != 0);
    bl_w_int(&w, "usable_b", s.usable_blue);
    bl_w_int(&w, "usable_a", s.usable_amber);
    grid_rows(&w, "blue", s.blue);
    grid_rows(&w, "amber", s.amber);
    if (bl_w_end(&w)) bl_send(buf);
}

static void send_calpt(int k)
{
    bacteria_cal_point_t p;
    bacteria_led_t led = k < CALPT_COUNT / 2 ? BACTERIA_LED_BLUE : BACTERIA_LED_AMBER;
    int rest = k % (CALPT_COUNT / 2);
    int gain = rest / BACTERIA_NUM_POWERS;
    int pct = (rest % BACTERIA_NUM_POWERS + 1) * 10;
    char buf[BL_LINE_BUF];
    bl_w_t w;
    if (!bacteria_get_calibration_point(led, gain, pct, &p)) return;
    bl_w_begin(&w, buf, sizeof(buf), "calpt");
    bl_w_str(&w, "led", led_name(led));
    bl_w_int(&w, "gain", gain);
    bl_w_int(&w, "pct", pct);
    bl_w_str(&w, "status", p.status);
    bl_w_int(&w, "min", p.threshold_pct);
    bl_w_i16s(&w, "blank", p.blank, BACTERIA_NUM_CHANNELS);
    bl_w_u16s(&w, "noise", p.noise, BACTERIA_NUM_CHANNELS);
    if (bl_w_end(&w)) bl_send(buf);
}

static void send_reading(const bacteria_reading_t *r)
{
    uint16_t sat[BACTERIA_NUM_CHANNELS];
    char buf[BL_LINE_BUF];
    bl_w_t w;
    for (int i = 0; i < BACTERIA_NUM_CHANNELS; i++) sat[i] = r->saturated[i] ? 1 : 0;
    bl_w_begin(&w, buf, sizeof(buf), "reading");
    bl_w_int(&w, "ms", (int64_t)bl_ms_from_board(r->ms));
    bl_w_str(&w, "src", r->source ? r->source : "");
    bl_w_str(&w, "phase", r->phase ? r->phase : "");
    bl_w_str(&w, "led", led_name(r->led));
    bl_w_int(&w, "led_pct", r->led == BACTERIA_LED_OFF ? 0 : r->led_power_pct);
    bl_w_int(&w, "gain", r->gain_index);
    bl_w_int(&w, "fs", r->full_scale);
    bl_w_u16s(&w, "sat", sat, BACTERIA_NUM_CHANNELS);
    bl_w_u16s(&w, "ch", r->ch, BACTERIA_NUM_CHANNELS);
    if (bl_w_end(&w)) bl_send(buf);   /* live only, never in the run file */
}

static void send_srun(const bacteria_run_t *r)
{
    char buf[BL_LINE_BUF];
    bl_w_t w;
    bl_w_begin(&w, buf, sizeof(buf), "srun");
    bl_w_int(&w, "ms", (int64_t)bl_ms_from_board(r->ms));
    bl_w_int(&w, "run", r->run);
    bl_w_int(&w, "runs", r->runs_planned);
    bl_w_int(&w, "pass", r->pass);
    bl_w_int(&w, "gain", r->gain_index);
    bl_w_int(&w, "pb", r->led_power_blue_pct);
    bl_w_int(&w, "pa", r->led_power_amber_pct);
    bl_w_bool(&w, "sat", r->saturated);
    bl_w_str(&w, "says", bl_says(r->answer, false, false));
    bl_w_str(&w, "reason", r->reason ? r->reason : "");
    bl_w_bool(&w, "cal", r->calibrated);
    bl_w_int(&w, "cyano", r->cyano_signal_pct);
    bl_w_int(&w, "cyano_min", r->cyano_threshold_pct);
    bl_w_int(&w, "algae", r->algae_signal_pct);
    bl_w_int(&w, "algae_min", r->algae_threshold_pct);
    bl_w_int(&w, "pc", r->pc_signal_pct);
    bl_w_int(&w, "back_b", r->light_back_blue_pct);
    bl_w_int(&w, "back_a", r->light_back_amber_pct);
    bl_w_int(&w, "move_b", r->moving_blue_pct);
    bl_w_int(&w, "move_a", r->moving_amber_pct);
    bl_w_u16s(&w, "dark1", r->dark1, BACTERIA_NUM_CHANNELS);
    bl_w_u16s(&w, "blue", r->blue, BACTERIA_NUM_CHANNELS);
    bl_w_u16s(&w, "dark2", r->dark2, BACTERIA_NUM_CHANNELS);
    bl_w_u16s(&w, "amber", r->amber, BACTERIA_NUM_CHANNELS);
    if (bl_w_end(&w)) bl_send_rec(buf);
}

static void send_sample(const bacteria_result_t *r)
{
    char buf[BL_LINE_BUF];
    const char *text = r->text ? r->text : "";
    size_t text_len = strlen(text);
    int32_t lat, lon;
    bool fix = false, have = bl_position(&lat, &lon, &fix);
    bl_w_t w;

    samples++;
    bl_w_begin(&w, buf, sizeof(buf), "sample");
    bl_w_int(&w, "ms", (int64_t)bl_now_ms());
    bl_w_int(&w, "n", samples);
    if (have) {
        bl_w_raw(&w, "lat", "");
        bl_w_e6(&w, lat);
        bl_w_raw(&w, "lon", "");
        bl_w_e6(&w, lon);
    } else {
        bl_w_null(&w, "lat");
        bl_w_null(&w, "lon");
    }
    bl_w_bool(&w, "fix", fix);
    bl_w_str(&w, "says", bl_says(r->answer, r->other_algae, true));
    bl_w_strn(&w, "text", text, text_len > TEXT_MAX ? TEXT_MAX : text_len);
    bl_w_str(&w, "reason", r->reason ? r->reason : "");
    bl_w_int(&w, "cyano", r->cyano_signal_pct);
    bl_w_int(&w, "cyano_min", r->cyano_threshold_pct);
    bl_w_int(&w, "algae", r->algae_signal_pct);
    bl_w_int(&w, "back", r->light_back_pct);
    bl_w_int(&w, "runs", r->runs);
    bl_w_int(&w, "runs_cyano", r->runs_cyano);
    bl_w_int(&w, "dur", r->duration_ms);
    if (bl_w_end(&w)) bl_send_rec(buf);
    bl_sample_counted();
}

/* ------------------------------------------------------------------ start-up and loop */

void bl_sensor_begin(void)
{
    if (!bacteria_begin()) bl_hw_debug("BoatLink: AS7341 sensor not found (check the wiring)");
}

void bl_sensor_hello(void)
{
    send_status();
    send_cal(-1);
}

void bl_sensor_update(void)
{
    uint64_t now = bl_hw_uptime_ms();
    bacteria_reading_t reading;
    bacteria_run_t run;
    bacteria_result_t result;
    bool passed;
    char line[sizeof(last_status)];

    bacteria_update();

    if (bacteria_get_reading(&reading)) {
        bool single = reading.source && strcmp(reading.source, "single") == 0;
        if (single || !reading_sent || now - last_reading_ms >= READING_GAP_MS) {
            reading_sent = true;
            last_reading_ms = now;
            send_reading(&reading);
        }
    }
    if (bacteria_get_run(&run)) send_srun(&run);
    if (bacteria_get_result(&result)) {
        send_sample(&result);
        if (own.running) {
            own.result = result;
            own.ready = true;
            own.running = false;
        }
    }
    if (bacteria_get_calibration_result(&passed)) {
        send_status();
        send_cal(passed ? 1 : 0);
    }
    if (now >= next_status_ms) {   /* "sensor" again when something changed */
        next_status_ms = now + STATUS_EVERY_MS;
        if (status_line(line, sizeof(line)) && strcmp(line, last_status) != 0) send_status();
    }
    if (calpt.on && now >= calpt.next_ms && bl_out_room(BL_OUT_LINE + 2)) {
        calpt.next_ms = now + CALPT_EVERY_MS;
        send_calpt(calpt.k++);
        if (calpt.k >= CALPT_COUNT) {
            calpt.on = false;
            send_cal(-1);
        }
    }
}

/* ------------------------------------------------------------------ commands */

static void own_test_stopped(void)
{
    if (!own.running) return;
    memset(&own.result, 0, sizeof(own.result));
    own.result.answer = BACTERIA_NO_RESULT;
    own.result.text = "Stopped";
    own.result.reason = "";
    own.ready = true;
    own.running = false;
}

/* An optional whole-number field: true if absent (*present false) or in lo..hi. */
static bool int_field(const char *line, size_t n, const char *key, int lo, int hi, bool *present, int *out)
{
    bl_jval_t v;
    int64_t x;
    *present = bl_json_get(line, n, key, &v);
    if (!*present) return true;
    if (!bl_jval_int(&v, &x) || x < lo || x > hi) return false;
    *out = (int)x;
    return true;
}

const char *bl_sensor_command(const char *t, const char *line, size_t n)
{
    if (strcmp(t, "s_get") == 0) {
        static bacteria_cal_summary_t s;
        send_status();
        bacteria_get_calibration_summary(&s);
        if (s.stored) {
            calpt.on = true;   /* the points go out from the loop, then "cal" */
            calpt.k = 0;
            calpt.next_ms = bl_hw_uptime_ms();
        } else {
            calpt.on = false;
            send_cal(-1);
        }
        return NULL;
    }
    if (strcmp(t, "s_stop") == 0) {
        bacteria_stop();
        own_test_stopped();
        send_status();
        return NULL;
    }
    if (bacteria_is_busy()) return "busy";

    if (strcmp(t, "s_set") == 0) {
        bool has_gain, has_pct;
        int gain = 0, pct = 0;
        if (!int_field(line, n, "gain", 0, BACTERIA_NUM_GAINS - 1, &has_gain, &gain) ||
            !int_field(line, n, "pct", 10, 100, &has_pct, &pct) || (!has_gain && !has_pct)) {
            return "bad";
        }
        if (has_gain && !bacteria_set_gain(gain)) return "busy";
        if (has_pct && !bacteria_set_test_power(pct)) return "busy";
        send_status();
        return NULL;
    }
    if (strcmp(t, "s_led") != 0 && strcmp(t, "s_read") != 0 && strcmp(t, "s_test") != 0 &&
        strcmp(t, "s_cal") != 0) {
        return "unknown";
    }
    if (!bacteria_sensor_found()) return "no_sensor";

    if (strcmp(t, "s_led") == 0) {
        bl_jval_t v;
        char name[8];
        bool has_pct;
        int pct = 100, led = -1;
        if (bl_json_get(line, n, "led", &v) && bl_jval_str(&v, name, sizeof(name), NULL)) {
            for (int i = 0; i < 3; i++) {
                if (strcmp(name, LED_NAMES[i]) == 0) led = i;
            }
        }
        if (led < 0 || !int_field(line, n, "pct", 0, 100, &has_pct, &pct)) return "bad";
        if (!bacteria_set_led((bacteria_led_t)led, pct)) return "busy";
    } else if (strcmp(t, "s_read") == 0) {
        if (!bacteria_read_now()) return "busy";
    } else if (strcmp(t, "s_test") == 0) {
        if (!bacteria_start_test()) return "busy";
    } else {
        if (!bacteria_start_calibration()) return "busy";
    }
    send_status();
    return NULL;
}

void bl_sensor_estop(void)
{
    bacteria_stop();
    own_test_stopped();
}

void bl_sensor_session_end(void)
{
    calpt.on = false;
    last_status[0] = '\0';
    reading_sent = false;
}

/* ------------------------------------------------------------------ the boat code's samples */

bool bl_sensor_take_sample(void)
{
    if (own.running || !bacteria_sensor_found() || bacteria_is_busy()) return false;
    if (!bacteria_start_test()) return false;
    own.running = true;
    own.ready = false;
    return true;
}

bool bl_sensor_sample_done(bacteria_result_t *result)
{
    if (!own.ready) return false;
    own.ready = false;
    if (result) *result = own.result;
    return true;
}
