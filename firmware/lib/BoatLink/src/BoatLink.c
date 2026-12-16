/*
 * BoatLink.c - the core: lines in and out, the session and the key, the commands, the modes
 * and their rules, telemetry and time (docs/PROTOCOL.md). See BoatLink.h for the API.
 *
 * Plain C, no board calls: the board is reached through internal/bl_hw.h only, so the PC
 * unit tests run this exact file.
 */
#include "BoatLink.h"

#include <stdio.h>
#include <string.h>

#include "internal/bl_core.h"
#include "internal/bl_crypto.h"
#include "internal/bl_hw.h"
#include "internal/bl_json.h"
#include "internal/bl_route.h"
#include "internal/bl_runs.h"
#include "internal/bl_sensor.h"
#include "internal/bl_settings.h"

#define OUT_SIZE    8192         /* bytes waiting for Bluetooth */
#define HOLD_SIZE   4096         /* messages a command causes, held until its ack is queued */
#define ACKS        8            /* remembered answers (PROTOCOL.md 5) */
#define ACK_LINE    160
#define TYPE_MAX    48
#define MAX_ID      2147483647
#define TEXT_MAX    120          /* longest event text we send */

/* ------------------------------------------------------------------ state */

typedef enum { CLOCK_BOOT = 0, CLOCK_APP, CLOCK_GPS } clock_t_;

static bool started = false;
static volatile boatlink_mode_t mode = BOATLINK_IDLE;   /* read by boatlink_may_drive() */
static int target = -1;
static int smp = 0;
static uint16_t boot_id;
static uint64_t next_tel_ms;

/* What the boat code reported. */
static bool have_pos = false, pos_fix = false;
static int32_t pos_lat, pos_lon;
static uint64_t fix_at_ms;
static int hdg = -1, spd10 = -1, bat = -1;   /* -1: unknown */

static clock_t_ clock_kind = CLOCK_BOOT;
static int64_t utc_offset_ms;   /* UTC = uptime + offset once the clock is known */

/* The link. */
static uint32_t link_gen;
static char in_line[BL_IN_LINE];
static size_t in_len;
static bool in_too_long;
static char out_q[OUT_SIZE];
static size_t out_head, out_used;
static char hold[HOLD_SIZE];
static size_t hold_len;
static bool holding = false;

/* The session (PROTOCOL.md 4). */
static char nonce[17];          /* "" until the app's hello */
static bool signed_in = false;
static struct {
    int64_t id;
    char t[TYPE_MAX];
    char line[ACK_LINE];
} acks[ACKS];
static int n_acks, next_ack;

/* Fast E-stop: counted in the Bluetooth task, caught up after the loop read the input. */
static bool mtest_allowed = false;
static int mtest = 0;                /* motor test: 0 off, 1 left, 2 right (PROTOCOL.md 5.5) */
static uint64_t mtest_ms;            /* the last m_test that started or renewed it */
static volatile uint32_t sniff_hits = 0;
static uint32_t sniff_done = 0;

/* ------------------------------------------------------------------ time */

uint64_t bl_now_ms(void)
{
    uint64_t up = bl_hw_uptime_ms();
    return clock_kind == CLOCK_BOOT ? up : (uint64_t)((int64_t)up + utc_offset_ms);
}

uint64_t bl_ms_from_board(uint32_t board_ms)
{
    uint32_t age = (uint32_t)bl_hw_uptime_ms() - board_ms;   /* wrap-safe, like millis() */
    return bl_now_ms() - age;
}

const char *bl_clock_name(void)
{
    return clock_kind == CLOCK_GPS ? "gps" : clock_kind == CLOCK_APP ? "app" : "boot";
}

bool bl_clock_known(void) { return clock_kind != CLOCK_BOOT; }
uint16_t bl_boot_id(void) { return boot_id; }
uint64_t boatlink_time_ms(void) { return bl_now_ms(); }

/* ------------------------------------------------------------------ debug output */

#if BOATLINK_DEBUG
static bool starts_with(const char *s, const char *prefix)
{
    return strncmp(s, prefix, strlen(prefix)) == 0;
}

static void debug_line(const char *dir, const char *line)
{
    static char buf[BL_OUT_LINE + 8];
    /* Level 1 leaves out the frequent ones; run file pieces are never printed. */
    if (starts_with(line, "{\"t\":\"run_chunk\"")) return;
    if (BOATLINK_DEBUG < 2 && (starts_with(line, "{\"t\":\"tel\"") || starts_with(line, "{\"t\":\"reading\"") ||
                               starts_with(line, "{\"t\":\"calpt\""))) {
        return;
    }
    snprintf(buf, sizeof(buf), "%s %s", dir, line);
    bl_hw_debug(buf);
}
#else
#define debug_line(dir, line) ((void)0)
#endif

/* ------------------------------------------------------------------ sending */

static bool ring_put(const char *s, size_t n)
{
    if (OUT_SIZE - out_used < n) return false;
    for (size_t k = 0; k < n; k++) out_q[(out_head + out_used + k) % OUT_SIZE] = s[k];
    out_used += n;
    return true;
}

void bl_send(const char *line)
{
    size_t n = strlen(line);
    if (n + 1 > BL_OUT_LINE) {
        bl_hw_debug("BoatLink: line too long, not sent");
        return;
    }
    if (!bl_hw_link_connected()) return;   /* nobody listening */
    debug_line(">", line);
    if (holding) {
        if (hold_len + n + 1 > HOLD_SIZE) {
            bl_hw_debug("BoatLink: too much to hold, line dropped");
            return;
        }
        memcpy(hold + hold_len, line, n);
        hold[hold_len + n] = '\n';
        hold_len += n + 1;
        return;
    }
    if (OUT_SIZE - out_used < n + 1) {
        bl_hw_debug("BoatLink: Bluetooth too slow, line dropped");
        return;
    }
    ring_put(line, n);
    ring_put("\n", 1);
}

void bl_send_rec(const char *line)
{
    bl_runs_record(line);
    bl_send(line);
}

bool bl_out_room(size_t n)
{
    return bl_hw_link_connected() && !holding && OUT_SIZE - out_used >= n;
}

/* Hand queued bytes to Bluetooth; what it does not take now goes next loop. */
static void flush_out(void)
{
    size_t budget = 2048;   /* keeps loop() fast */
    while (out_used > 0 && budget > 0) {
        size_t chunk = out_used;
        if (chunk > OUT_SIZE - out_head) chunk = OUT_SIZE - out_head;
        if (chunk > budget) chunk = budget;
        size_t sent = bl_hw_link_write(out_q + out_head, chunk);
        out_head = (out_head + sent) % OUT_SIZE;
        out_used -= sent;
        budget -= sent;
        if (sent < chunk) break;
    }
    if (out_used == 0) out_head = 0;
}

static void send_error(const char *why, const char *line, size_t n)
{
    char buf[160];
    bl_w_t w;
    bl_w_begin(&w, buf, sizeof(buf), "error");
    bl_w_str(&w, "why", why);
    bl_w_strn(&w, "text", line, n > 40 ? 40 : n);
    if (bl_w_end(&w)) bl_send(buf);
}

/* ------------------------------------------------------------------ telemetry and events */

static bool fix_now(void)
{
    return pos_fix && bl_hw_uptime_ms() - fix_at_ms < BOATLINK_FIX_LOST_MS;
}

bool bl_position(int32_t *lat_e6, int32_t *lon_e6, bool *fix)
{
    *lat_e6 = pos_lat;
    *lon_e6 = pos_lon;
    *fix = have_pos && fix_now();
    return have_pos;
}

static const char *mode_name(boatlink_mode_t m)
{
    switch (m) {
    case BOATLINK_READY:   return "ready";
    case BOATLINK_MISSION: return "mission";
    case BOATLINK_STOPPED: return "stopped";
    default:               return "idle";
    }
}

bool bl_is_armed(void) { return mode == BOATLINK_READY || mode == BOATLINK_MISSION; }
bool bl_on_mission(void) { return mode == BOATLINK_MISSION; }
void bl_sample_counted(void) { smp++; }

const char *bl_tel_line(char *buf, size_t cap)
{
    const boatlink_route_t *r = bl_route_get();
    bl_w_t w;
    bl_w_begin(&w, buf, cap, "tel");
    bl_w_int(&w, "ms", (int64_t)bl_now_ms());
    bl_w_str(&w, "clock", bl_clock_name());
    bl_w_str(&w, "arm", bl_is_armed() ? "armed" : "disarmed");
    bl_w_str(&w, "mode", mode_name(mode));
    if (have_pos) {
        bl_w_raw(&w, "lat", "");
        bl_w_e6(&w, pos_lat);
        bl_w_raw(&w, "lon", "");
        bl_w_e6(&w, pos_lon);
    } else {
        bl_w_null(&w, "lat");
        bl_w_null(&w, "lon");
    }
    bl_w_bool(&w, "fix", have_pos && fix_now());
    if (hdg >= 0) bl_w_int(&w, "hdg", hdg); else bl_w_null(&w, "hdg");
    if (spd10 >= 0) bl_w_dec1(&w, "spd", spd10); else bl_w_null(&w, "spd");
    if (bat >= 0) bl_w_int(&w, "bat", bat); else bl_w_null(&w, "bat");
    bl_w_str(&w, "route", r ? r->id : NULL);
    bl_w_int(&w, "wp", mode == BOATLINK_MISSION ? target : -1);
    bl_w_int(&w, "smp", smp);
    bl_w_bool(&w, "sd", bl_runs_sd_ok());
    return bl_w_end(&w);
}

static void send_tel(void)
{
    char buf[BL_LINE_BUF];
    if (bl_tel_line(buf, sizeof(buf))) bl_send(buf);
}

static bool is_stop_event(const char *what)
{
    return strcmp(what, "mission_done") == 0 || strcmp(what, "estop") == 0 ||
           strcmp(what, "fence") == 0 || strcmp(what, "disarmed") == 0 || strcmp(what, "stopped") == 0;
}

void bl_event(const char *what, const char *text)
{
    char buf[BL_LINE_BUF];
    bl_w_t w;
    bl_w_begin(&w, buf, sizeof(buf), "event");
    bl_w_int(&w, "ms", (int64_t)bl_now_ms());
    bl_w_str(&w, "what", what);
    if (text && text[0]) {
        size_t n = strlen(text);
        bl_w_strn(&w, "text", text, n > TEXT_MAX ? TEXT_MAX : n);
    }
    if (bl_w_end(&w)) bl_send_rec(buf);

    /* An event that ends the mission closes the run: where it stopped, then run_close. */
    if (bl_runs_recording() && is_stop_event(what)) {
        if (bl_tel_line(buf, sizeof(buf))) bl_runs_record(buf);
        bl_runs_close(what);
    }
}

static void mtest_end(void)
{
    if (mtest == 0) return;
    mtest = 0;
    bl_event("m_test", "off");
}

/* Disarm into IDLE or STOPPED (no event: the caller sends the right one). */
static void stop_to(boatlink_mode_t m)
{
    mtest_end();
    mode = m;
    target = -1;
}

/* E-stop: false if already stopped (re-sent E-stops change nothing). */
static bool do_estop(void)
{
    bl_sensor_estop();
    mtest_end();   /* also when already stopped */
    if (mode == BOATLINK_STOPPED) return false;
    stop_to(BOATLINK_STOPPED);
    return true;
}

/* ------------------------------------------------------------------ the session */

static void end_session(void)
{
    nonce[0] = '\0';
    signed_in = false;
    n_acks = 0;
    next_ack = 0;
    bl_route_cancel_upload();
    bl_runs_stop_download();
    bl_sensor_session_end();
    mtest_end();   /* nobody could end it any more */
}

static const char *find_ack(int64_t id, const char *t)
{
    for (int k = 0; k < n_acks; k++) {
        if (acks[k].id == id && strcmp(acks[k].t, t) == 0) return acks[k].line;
    }
    return NULL;
}

static void remember_ack(int64_t id, const char *t, const char *line)
{
    acks[next_ack].id = id;
    strncpy(acks[next_ack].t, t, TYPE_MAX - 1);
    acks[next_ack].t[TYPE_MAX - 1] = '\0';
    strncpy(acks[next_ack].line, line, ACK_LINE - 1);
    acks[next_ack].line[ACK_LINE - 1] = '\0';
    next_ack = (next_ack + 1) % ACKS;
    if (n_acks < ACKS) n_acks++;
}

/* ------------------------------------------------------------------ commands */

typedef struct {
    const char *line;
    size_t n;
} cmd_t;

static bool get_str(const cmd_t *c, const char *key, char *buf, size_t cap, size_t *len)
{
    bl_jval_t v;
    return bl_json_get(c->line, c->n, key, &v) && bl_jval_str(&v, buf, cap, len);
}

static bool get_int(const cmd_t *c, const char *key, int64_t *out)
{
    bl_jval_t v;
    return bl_json_get(c->line, c->n, key, &v) && bl_jval_int(&v, out);
}

static const char *cmd_hello(void)
{
    char buf[BL_LINE_BUF];
    bl_w_t w;
    end_session();   /* a new session: new challenge, signed out, nothing remembered */
    snprintf(nonce, sizeof(nonce), "%08lx%08lx", (unsigned long)bl_hw_random32(),
             (unsigned long)bl_hw_random32());
    bl_w_begin(&w, buf, sizeof(buf), "hello");
    bl_w_int(&w, "proto", BOATLINK_PROTO);
    bl_w_str(&w, "fw", BOATLINK_FW);
    bl_w_str(&w, "board", BOATLINK_BOARD_NAME);
    bl_w_str(&w, "boat", BOATLINK_NAME);
    bl_w_int(&w, "boot", boot_id);
    bl_w_int(&w, "up", (int64_t)(bl_hw_uptime_ms() / 1000));
    bl_w_str(&w, "nonce", nonce);
    bl_w_bool(&w, "key", BOATLINK_KEY[0] != '\0');
    if (bl_w_end(&w)) bl_send(buf);
    send_tel();
    bl_sensor_hello();
    bl_settings_hello();
    return NULL;
}

static const char *cmd_auth(const cmd_t *c)
{
    char mac[24], expect[17];
    if (BOATLINK_KEY[0] == '\0') {
        signed_in = true;   /* bench mode: no key */
        return NULL;
    }
    if (nonce[0] == '\0' || !get_str(c, "mac", mac, sizeof(mac), NULL)) return "bad";
    bl_auth_mac(BOATLINK_KEY, nonce, expect);
    if (strcmp(mac, expect) != 0) return "bad_key";
    signed_in = true;
    return NULL;
}

static const char *cmd_time(const cmd_t *c)
{
    int64_t utc;
    if (!get_int(c, "utc", &utc) || utc <= 0) return "bad";
    if (clock_kind != CLOCK_GPS) {   /* GPS time wins */
        clock_kind = CLOCK_APP;
        utc_offset_ms = utc - (int64_t)bl_hw_uptime_ms();
    }
    return NULL;
}

static const char *cmd_arm(const cmd_t *c)
{
    bl_jval_t v;
    bool no_fix_ok = bl_json_get(c->line, c->n, "no_fix_ok", &v) && v.type == BL_J_TRUE;
    bool fix = have_pos && fix_now();

    if (bl_is_armed()) return NULL;   /* already armed: nothing changes */
    if (!bl_route_get()) return "no_route";
    if (!bl_runs_sd_ok()) return "no_sd";
    if (bacteria_is_busy()) return "busy";
    if (!fix && !no_fix_ok) return "no_fix";
    if (fix && !bl_route_inside(pos_lat, pos_lon)) return "outside_fence";
    mode = BOATLINK_READY;
    bl_event("armed", fix ? NULL : "no GPS fix");
    return NULL;
}

static const char *cmd_start(void)
{
    char buf[BL_LINE_BUF];
    if (!bl_is_armed()) return "not_armed";
    if (mode == BOATLINK_MISSION) return NULL;   /* already running */
    if (!bl_runs_sd_ok() || !bl_runs_start(bl_route_get())) return "no_sd";
    if (bl_tel_line(buf, sizeof(buf))) bl_runs_record(buf);   /* where the mission starts */
    mode = BOATLINK_MISSION;
    target = 0;
    smp = 0;
    bl_event("started", bl_runs_current_id());
    return NULL;
}

static const char *cmd_disarm(void)
{
    if (!bl_is_armed()) {
        if (mode == BOATLINK_STOPPED) mode = BOATLINK_IDLE;   /* from stopped: no event */
        return NULL;
    }
    stop_to(BOATLINK_IDLE);
    bl_event("disarmed", NULL);
    return NULL;
}

static const char *cmd_route(const char *t, const cmd_t *c)
{
    if (bl_is_armed()) return "armed";
    if (strcmp(t, "route_begin") == 0) {
        char id[BL_ROUTE_ID_MAX + 2], crc[12];
        int64_t n, len;
        if (!get_str(c, "route", id, sizeof(id), NULL) || !get_int(c, "n", &n) ||
            !get_int(c, "len", &len) || !get_str(c, "crc", crc, sizeof(crc), NULL)) {
            return "bad";
        }
        return bl_route_cmd_begin(id, n, len, crc);
    }
    if (strcmp(t, "route_chunk") == 0) {
        char d[BL_ROUTE_PIECE + 2];
        size_t d_len;
        int64_t i;
        if (!get_int(c, "i", &i) || !get_str(c, "d", d, sizeof(d), &d_len)) return "bad";
        return bl_route_cmd_chunk(i, d, d_len);
    }
    const char *why = bl_route_cmd_end();
    if (!why) {
        target = -1;
        bl_event("route_stored", bl_route_get()->id);
    }
    return why;
}

static const char *cmd_run_get(const cmd_t *c)
{
    char id[BL_RUN_ID_MAX + 2];
    bl_jval_t v;
    int64_t from = 0;
    if (!get_str(c, "run", id, sizeof(id), NULL)) id[0] = '\0';
    if (bl_json_get(c->line, c->n, "from", &v) && (!bl_jval_int(&v, &from) || from < 0)) from = -1;
    return bl_runs_get(id, from);
}

static bool is_sensor_cmd(const char *t)
{
    static const char *const S[] = { "s_led", "s_read", "s_test", "s_cal", "s_stop", "s_set", "s_get" };
    for (size_t k = 0; k < sizeof(S) / sizeof(S[0]); k++) {
        if (strcmp(t, S[k]) == 0) return true;
    }
    return false;
}

static bool is_unlocked(const char *t)
{
    static const char *const U[] = { "hello", "auth", "ping", "time", "runs", "run_get", "run_stop",
                                     "s_get", "estop" };
    for (size_t k = 0; k < sizeof(U) / sizeof(U[0]); k++) {
        if (strcmp(t, U[k]) == 0) return true;
    }
    return false;
}

static const char *cmd_m_test(const cmd_t *c)
{
    static const char *const NAMES[] = { "off", "left", "right" };
    char m[8];
    int want = -1;
    if (!mtest_allowed) return "unknown";
    if (!get_str(c, "motor", m, sizeof(m), NULL)) return "bad";
    for (int k = 0; k < 3; k++) {
        if (strcmp(m, NAMES[k]) == 0) want = k;
    }
    if (want < 0) return "bad";
    if (want == 0) {
        mtest_end();
        return NULL;
    }
    if (bl_is_armed()) return "armed";
    mtest_ms = bl_hw_uptime_ms();
    if (want != mtest) {
        mtest = want;
        bl_event("m_test", NAMES[want]);
    }
    return NULL;
}

/* NULL when accepted, else the refusal (PROTOCOL.md 5.2). */
static const char *dispatch(const char *t, const cmd_t *c)
{
    if (BOATLINK_KEY[0] != '\0' && !signed_in && !is_unlocked(t)) return "locked";
    if (is_sensor_cmd(t)) {
        if (bl_is_armed() && strcmp(t, "s_get") != 0) return "armed";
        return bl_sensor_command(t, c->line, c->n);
    }
    if (strcmp(t, "hello") == 0) return cmd_hello();
    if (strcmp(t, "auth") == 0) return cmd_auth(c);
    if (strcmp(t, "ping") == 0) return NULL;
    if (strcmp(t, "time") == 0) return cmd_time(c);
    if (strcmp(t, "arm") == 0) return cmd_arm(c);
    if (strcmp(t, "start") == 0) return cmd_start();
    if (strcmp(t, "disarm") == 0) return cmd_disarm();
    if (strcmp(t, "estop") == 0) {
        if (do_estop()) bl_event("estop", NULL);
        return NULL;
    }
    if (strncmp(t, "route_", 6) == 0 &&
        (strcmp(t, "route_begin") == 0 || strcmp(t, "route_chunk") == 0 || strcmp(t, "route_end") == 0)) {
        return cmd_route(t, c);
    }
    if (strcmp(t, "runs") == 0) {
        bl_runs_list();
        return NULL;
    }
    if (strcmp(t, "run_get") == 0) return cmd_run_get(c);
    if (strcmp(t, "b_set") == 0) return bl_settings_command(c->line, c->n);
    if (strcmp(t, "m_test") == 0) return cmd_m_test(c);
    if (strcmp(t, "run_stop") == 0) {
        bl_runs_stop_download();
        return NULL;
    }
    return "unknown";
}

/* One complete line from the app. Never crashes on bad input: answers it with "error". */
static void handle_line(const char *line, size_t n)
{
    char t[TYPE_MAX], ack[ACK_LINE];
    bl_jval_t v;
    int64_t id;
    cmd_t c = { line, n };
    boatlink_mode_t before = mode;
    bl_w_t w;

    debug_line("<", line);
    if (!bl_json_is_object(line, n)) {
        send_error("bad_json", line, n);
        return;
    }
    if (!get_str(&c, "t", t, sizeof(t), NULL)) {
        send_error("no_type", line, n);
        return;
    }
    if (!bl_json_get(line, n, "id", &v) || !bl_jval_int(&v, &id) || id < 1 || id > MAX_ID) {
        if (strcmp(t, "estop") == 0 && do_estop()) {   /* E-stop is always done */
            bl_event("estop", NULL);
            send_tel();
        }
        send_error("no_id", line, n);
        return;
    }
    const char *again = find_ack(id, t);
    if (again) {   /* re-sent: the same answer, not done twice */
        bl_send(again);
        return;
    }

    holding = true;
    hold_len = 0;
    const char *why = dispatch(t, &c);
    holding = false;

    bl_w_begin(&w, ack, sizeof(ack), "ack");
    bl_w_int(&w, "id", id);
    bl_w_str(&w, "cmd", t);
    bl_w_bool(&w, "ok", why == NULL);
    if (why) bl_w_str(&w, "why", why);
    if (bl_w_end(&w)) {
        remember_ack(id, t, ack);
        bl_send(ack);
    }
    if (hold_len > 0 && !ring_put(hold, hold_len)) bl_hw_debug("BoatLink: Bluetooth too slow, answer dropped");
    hold_len = 0;
    if (mode != before) {
        mtest_end();   /* e.g. disarm from stopped */
        send_tel();    /* at once after every mode change */
    }
}

static void read_input(void)
{
    char buf[128];
    size_t got;
    int budget = 8;   /* at most ~1 kB per loop */
    while (budget-- > 0 && (got = bl_hw_link_read(buf, sizeof(buf))) > 0) {
        for (size_t k = 0; k < got; k++) {
            char ch = buf[k];
            if (ch == '\n') {
                if (in_len > 0 && in_line[in_len - 1] == '\r') in_len--;
                in_line[in_len] = '\0';
                if (in_too_long) send_error("too_long", in_line, in_len);
                else if (in_len > 0) handle_line(in_line, in_len);
                in_len = 0;
                in_too_long = false;
            } else if (in_len < BL_IN_LINE - 1) {
                in_line[in_len++] = ch;
            } else {
                in_too_long = true;   /* keep the start for the error text */
            }
        }
    }
}

/* ------------------------------------------------------------------ fast E-stop */

void bl_core_rx_sniff(const uint8_t *data, size_t len)
{
    static const char PATTERN[] = "\"estop\"";
    static char window[sizeof(PATTERN) - 1];
    for (size_t k = 0; k < len; k++) {
        memmove(window, window + 1, sizeof(window) - 1);
        window[sizeof(window) - 1] = (char)data[k];
        if (memcmp(window, PATTERN, sizeof(window)) == 0) sniff_hits++;
    }
}

/* ------------------------------------------------------------------ start-up and the loop */

bool boatlink_begin(void)
{
    char msg[96];
    bool ok;
    if (started) return true;
    started = true;
    boot_id = (uint16_t)(bl_hw_random32() % 65535u + 1u);
    bl_sensor_begin();   /* BacteriaSensor also mounts the flash file system */
    bl_route_load();
    bl_runs_begin();
    ok = bl_hw_link_begin(BOATLINK_NAME);
    link_gen = bl_hw_link_generation();
    next_tel_ms = bl_hw_uptime_ms() + BOATLINK_TEL_MS;
    snprintf(msg, sizeof(msg), "BoatLink: %s, Bluetooth name \"%s\"%s", BOATLINK_FW, BOATLINK_NAME,
             ok ? "" : " - BLUETOOTH FAILED");
    bl_hw_debug(msg);
    return ok;
}

void boatlink_update(void)
{
    uint32_t gen, hits;
    uint64_t now;

    if (!started) return;

    /* A new connection or a lost one: the session ends, half lines and queued output go. */
    gen = bl_hw_link_generation();
    if (gen != link_gen) {
        link_gen = gen;
        end_session();
        in_len = 0;
        in_too_long = false;
        out_head = out_used = 0;
        bl_hw_debug(bl_hw_link_connected() ? "BoatLink: app connected" : "BoatLink: app disconnected");
    }

    hits = sniff_hits;   /* every "estop" seen so far is in the input read now */
    read_input();
    sniff_done = hits;
    bl_hw_link_service();

    bl_sensor_update();
    bl_runs_update();
    bl_settings_update();

    now = bl_hw_uptime_ms();
    if (mtest != 0 && now - mtest_ms >= BOATLINK_MTEST_MS) mtest_end();
    if (now >= next_tel_ms) {
        char buf[BL_LINE_BUF];
        next_tel_ms = (now - next_tel_ms > BOATLINK_TEL_MS) ? now + BOATLINK_TEL_MS : next_tel_ms + BOATLINK_TEL_MS;
        bool sd_before = bl_runs_sd_ok();
        if (bl_tel_line(buf, sizeof(buf))) {
            bl_runs_record(buf);   /* also out of range: the card is the full record */
            if (bl_runs_sd_ok() != sd_before) bl_tel_line(buf, sizeof(buf));   /* the card just failed */
            bl_send(buf);
        }
    }
    flush_out();
}

/* ------------------------------------------------------------------ what the boat code reports */

static int32_t to_e6(double deg)
{
    double x = deg * 1000000.0;
    return (int32_t)(x >= 0 ? x + 0.5 : x - 0.5);
}

void boatlink_set_position(double lat, double lon, bool fix)
{
    if (!(lat >= -90.0 && lat <= 90.0 && lon >= -180.0 && lon <= 180.0)) return;   /* also NaN */
    pos_lat = to_e6(lat);
    pos_lon = to_e6(lon);
    have_pos = true;
    pos_fix = fix;
    if (fix) fix_at_ms = bl_hw_uptime_ms();

    /* The geofence, on a mission and only with a fix (PROTOCOL.md 7). */
    if (fix && mode == BOATLINK_MISSION && bl_route_get() && !bl_route_inside(pos_lat, pos_lon)) {
        stop_to(BOATLINK_STOPPED);
        bl_event("fence", NULL);
        send_tel();
    }
}

void boatlink_set_gps_time(uint64_t utc_ms)
{
    if (utc_ms == 0) return;
    clock_kind = CLOCK_GPS;
    utc_offset_ms = (int64_t)utc_ms - (int64_t)bl_hw_uptime_ms();
}

void boatlink_set_motion(int heading_deg, float speed_mps)
{
    hdg = heading_deg < 0 ? -1 : heading_deg % 360;
    spd10 = speed_mps < 0 ? -1 : (int)(speed_mps * 10.0f + 0.5f);
}

void boatlink_set_battery(int percent)
{
    bat = percent < 0 ? -1 : percent > 100 ? 100 : percent;
}

/* ------------------------------------------------------------------ driving */

bool boatlink_may_drive(void)
{
    /* An "estop" that arrived but is not handled yet already stops the boat. */
    return mode == BOATLINK_MISSION && sniff_hits == sniff_done;
}

void boatlink_allow_motor_test(void) { mtest_allowed = true; }

int boatlink_motor_test(void)
{
    /* An "estop" that arrived but is not handled yet already ends it. */
    return (bl_is_armed() || sniff_hits != sniff_done) ? 0 : mtest;
}

const boatlink_route_t *boatlink_route(void) { return bl_route_get(); }

int boatlink_target(void) { return mode == BOATLINK_MISSION ? target : -1; }

void boatlink_set_target(int t)
{
    const boatlink_route_t *r = bl_route_get();
    if (mode == BOATLINK_MISSION && r && t >= 0 && t <= r->n_wp) target = t;
}

void boatlink_mission_done(void)
{
    if (mode != BOATLINK_MISSION) return;
    stop_to(BOATLINK_IDLE);
    bl_event("mission_done", NULL);
    send_tel();
}

void boatlink_stop(const char *why)
{
    if (!bl_is_armed()) return;
    stop_to(BOATLINK_STOPPED);
    bl_event("stopped", why ? why : "");
    send_tel();
}

bool boatlink_take_sample(void) { return bl_sensor_take_sample(); }
bool boatlink_sample_done(bacteria_result_t *result) { return bl_sensor_sample_done(result); }

/* ------------------------------------------------------------------ status */

boatlink_mode_t boatlink_mode(void) { return mode; }
bool boatlink_armed(void) { return bl_is_armed(); }
bool boatlink_connected(void) { return bl_hw_link_connected(); }
bool boatlink_sd_ok(void) { return bl_runs_sd_ok(); }

void boatlink_note(const char *text)
{
    bl_event("note", text);
}
