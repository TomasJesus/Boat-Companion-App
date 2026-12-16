/*
 * test_main.c - PC unit tests of BoatLink against docs/PROTOCOL.md, on a fake board.
 *
 * Run: pio test -e native
 * The first tests check the plain parts (CRC, key, JSON, routes). The rest are ONE boat
 * session in order (BoatLink keeps its state between tests, like a real boat).
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unity.h>

#include "BoatLink.h"
#include "fake_hw.h"
#include "internal/bl_core.h"
#include "internal/bl_crypto.h"
#include "internal/bl_json.h"
#include "internal/bl_route.h"
#include "internal/bl_runs.h"

/* The route of PROTOCOL.md 11: 200 bytes, CRC 12a84a1c. */
static const char ROUTE[] =
    "{\"start\":[54.909889,9.782853],\"wp\":[[54.910302,9.781900],[54.910750,9.783120]],"
    "\"end\":[54.909950,9.783400],\"fence\":[[54.909500,9.781200],[54.911200,9.781200],"
    "[54.911200,9.784100],[54.909500,9.784100]]}";

static char out[262144];   /* what the boat sent for the last command */
static char nonce[17];
static int next_id = 100;

void setUp(void) {}
void tearDown(void) {}

/* ------------------------------------------------------------------ helpers */

static const char *update(void)
{
    boatlink_update();
    strcpy(out, fake_take_output());
    return out;
}

static const char *send(const char *line)
{
    fake_app_line(line);
    return update();
}

/* A command with the next id: e.g. cmd("arm", ",\"no_fix_ok\":true"). */
static const char *cmd(const char *t, const char *fields)
{
    char line[300];
    snprintf(line, sizeof(line), "{\"t\":\"%s\",\"id\":%d%s}", t, ++next_id, fields ? fields : "");
    return send(line);
}

/* The line of `text` that contains `part` (copied), or NULL. */
static const char *line_with(const char *text, const char *part)
{
    static char line[2048];
    const char *p = strstr(text, part);
    if (!p) return NULL;
    while (p > text && p[-1] != '\n') p--;
    const char *e = strchr(p, '\n');
    size_t n = e ? (size_t)(e - p) : strlen(p);
    if (n >= sizeof(line)) n = sizeof(line) - 1;
    memcpy(line, p, n);
    line[n] = '\0';
    return line;
}

static void expect_ack(const char *text, const char *command, const char *why)
{
    char want[160];
    if (why) snprintf(want, sizeof(want), "\"cmd\":\"%s\",\"ok\":false,\"why\":\"%s\"}", command, why);
    else snprintf(want, sizeof(want), "\"cmd\":\"%s\",\"ok\":true}", command);
    TEST_ASSERT_NOT_NULL_MESSAGE(strstr(text, want), text);
    TEST_ASSERT_EQUAL_STRING_LEN("{\"t\":\"ack\"", text, 10);   /* the ack comes first */
}

static void upload_route(const char *text, const char *crc_hex)
{
    char line[400], begin[160];
    size_t len = strlen(text);
    int n = (int)((len + 159) / 160);
    snprintf(begin, sizeof(begin), ",\"route\":\"r%s\",\"n\":%d,\"len\":%d,\"crc\":\"%s\"", crc_hex, n, (int)len, crc_hex);
    expect_ack(cmd("route_begin", begin), "route_begin", NULL);
    for (int i = 0; i < n; i++) {
        bl_w_t w;
        size_t piece = len - (size_t)i * 160 < 160 ? len - (size_t)i * 160 : 160;
        bl_w_begin(&w, line, sizeof(line), "route_chunk");
        bl_w_int(&w, "id", ++next_id);
        bl_w_int(&w, "i", i);
        bl_w_strn(&w, "d", text + i * 160, piece);
        TEST_ASSERT_NOT_NULL(bl_w_end(&w));
        expect_ack(send(line), "route_chunk", NULL);
    }
}

static uint32_t crc_of(const char *s, size_t n) { return bl_crc32(0, s, n); }

/* ------------------------------------------------------------------ plain parts */

static void test_crc32_check_value(void)
{
    char hex[9];
    bl_crc_hex(bl_crc32(0, "123456789", 9), hex);
    TEST_ASSERT_EQUAL_STRING("cbf43926", hex);
    /* in pieces gives the same */
    TEST_ASSERT_EQUAL_HEX32(bl_crc32(0, "123456789", 9), bl_crc32(bl_crc32(0, "1234", 4), "56789", 5));
}

static void test_auth_mac_check_value(void)
{
    char mac[17];
    bl_auth_mac("SPRO3G11D", "9f3a61c07be24d18", mac);
    TEST_ASSERT_EQUAL_STRING("ac48f70fd29a0003", mac);
}

static void test_json_reader(void)
{
    const char *s = "{\"t\":\"x\",\"a\":[1,2],\"s\":\"a\\\"b\\u0041\",\"n\":-12,\"f\":54.9098895}";
    bl_jval_t v;
    char buf[16];
    int64_t i;
    int32_t e6;
    TEST_ASSERT_TRUE(bl_json_is_object(s, strlen(s)));
    TEST_ASSERT_TRUE(bl_json_get(s, strlen(s), "s", &v));
    TEST_ASSERT_TRUE(bl_jval_str(&v, buf, sizeof(buf), NULL));
    TEST_ASSERT_EQUAL_STRING("a\"bA", buf);
    TEST_ASSERT_TRUE(bl_json_get(s, strlen(s), "n", &v) && bl_jval_int(&v, &i));
    TEST_ASSERT_EQUAL_INT64(-12, i);
    TEST_ASSERT_TRUE(bl_json_get(s, strlen(s), "f", &v) && bl_jval_e6(&v, &e6));
    TEST_ASSERT_EQUAL_INT32(54909890, e6);   /* rounded on the 7th decimal */
    TEST_ASSERT_FALSE(bl_json_get(s, strlen(s), "zz", &v));
    TEST_ASSERT_FALSE(bl_json_is_object("{\"t\":1", 6));
    TEST_ASSERT_FALSE(bl_json_is_object("[1]", 3));
    TEST_ASSERT_FALSE(bl_json_is_object("{\"t\":\"\xc3\xa9\"}", 9));   /* ASCII only */
}

static void test_json_writer(void)
{
    char buf[64];
    bl_w_t w;
    bl_w_begin(&w, buf, sizeof(buf), "x");
    bl_w_str(&w, "s", "a\"b\n\x7f");
    bl_w_point(&w, "p", -500000, 9782853);
    bl_w_dec1(&w, "spd", 14);
    TEST_ASSERT_EQUAL_STRING("{\"t\":\"x\",\"s\":\"a\\\"b\\n\\u007f\",\"p\":[-0.500000,9.782853],\"spd\":1.4}", bl_w_end(&w));
    bl_w_begin(&w, buf, 10, "too_long_for_this");
    TEST_ASSERT_NULL(bl_w_end(&w));   /* marked bad, never cut */
}

static void test_route_parse_example(void)
{
    boatlink_route_t r;
    TEST_ASSERT_EQUAL_UINT32(0x12a84a1c, crc_of(ROUTE, strlen(ROUTE)));
    TEST_ASSERT_EQUAL(200, strlen(ROUTE));
    TEST_ASSERT_NULL(bl_route_parse(ROUTE, strlen(ROUTE), &r));
    TEST_ASSERT_EQUAL(2, r.n_wp);
    TEST_ASSERT_EQUAL(4, r.n_fence);
    TEST_ASSERT_EQUAL_INT32(54910302, r.wp[0].lat_e6);
    TEST_ASSERT_EQUAL_INT32(9783400, r.end.lon_e6);
    bl_route_free(&r);

    /* a waypoint outside the fence, too few corners, no end: all "bad" */
    const char *outside = "{\"start\":[0.5,0.5],\"wp\":[[2,2]],\"end\":[0.5,0.5],\"fence\":[[0,0],[1,0],[1,1],[0,1]]}";
    const char *corners = "{\"start\":[0.5,0.5],\"wp\":[],\"end\":[0.5,0.5],\"fence\":[[0,0],[1,0]]}";
    const char *no_end = "{\"start\":[0.5,0.5],\"wp\":[],\"fence\":[[0,0],[1,0],[1,1]]}";
    TEST_ASSERT_EQUAL_STRING("bad", bl_route_parse(outside, strlen(outside), &r));
    TEST_ASSERT_EQUAL_STRING("bad", bl_route_parse(corners, strlen(corners), &r));
    TEST_ASSERT_EQUAL_STRING("bad", bl_route_parse(no_end, strlen(no_end), &r));
}

static void test_point_in_polygon(void)
{
    const boatlink_point_t sq[] = { { 0, 0 }, { 1000000, 0 }, { 1000000, 1000000 }, { 0, 1000000 } };
    TEST_ASSERT_TRUE(bl_point_in_polygon(500000, 500000, sq, 4));
    TEST_ASSERT_FALSE(bl_point_in_polygon(1500000, 500000, sq, 4));
    TEST_ASSERT_FALSE(bl_point_in_polygon(500000, -1, sq, 4));
}

static void test_run_id_from_utc(void)
{
    char id[16];
    bl_run_id_from_utc(1796561315320ULL, id);
    TEST_ASSERT_EQUAL_STRING("r261206_124835", id);
    bl_run_id_from_utc(951782400000ULL, id);   /* 29 Feb 2000 */
    TEST_ASSERT_EQUAL_STRING("r000229_000000", id);
}

/* ------------------------------------------------------------------ one boat session */

static void test_boots_idle_and_disarmed(void)
{
    TEST_ASSERT_TRUE(boatlink_begin());
    TEST_ASSERT_EQUAL(BOATLINK_IDLE, boatlink_mode());
    TEST_ASSERT_FALSE(boatlink_may_drive());
    TEST_ASSERT_TRUE(boatlink_sd_ok());
    TEST_ASSERT_NULL(boatlink_route());
}

static void test_hello_answers_in_order(void)
{
    fake_connect();
    update();
    const char *o = send("{\"t\":\"hello\",\"id\":1}");
    expect_ack(o, "hello", NULL);
    const char *hello = strstr(o, "{\"t\":\"hello\"");
    const char *tel = strstr(o, "{\"t\":\"tel\"");
    const char *sensor = strstr(o, "{\"t\":\"sensor\"");
    const char *cal = strstr(o, "{\"t\":\"cal\"");
    TEST_ASSERT_NOT_NULL(hello);
    TEST_ASSERT_TRUE(hello < tel && tel < sensor && sensor < cal);
    TEST_ASSERT_NOT_NULL(strstr(hello, "\"proto\":1,\"fw\":\"boatlink-1.2\""));
    TEST_ASSERT_NOT_NULL(strstr(hello, "\"key\":true"));
    TEST_ASSERT_NOT_NULL(strstr(sensor, "\"found\":false"));
    TEST_ASSERT_NOT_NULL(strstr(tel, "\"clock\":\"boot\",\"arm\":\"disarmed\",\"mode\":\"idle\",\"lat\":null"));
    TEST_ASSERT_NOT_NULL(strstr(tel, "\"wp\":-1,\"smp\":0,\"sd\":true"));
    memcpy(nonce, strstr(hello, "\"nonce\":\"") + 9, 16);
    nonce[16] = '\0';
    TEST_ASSERT_EQUAL(16, strspn(nonce, "0123456789abcdef"));
}

static void test_locked_until_auth(void)
{
    char mac[17], fields[64];
    expect_ack(cmd("arm", NULL), "arm", "locked");
    expect_ack(cmd("route_end", NULL), "route_end", "locked");
    expect_ack(cmd("b_set", ",\"motor_pct\":40"), "b_set", "locked");
    expect_ack(cmd("m_test", ",\"motor\":\"left\""), "m_test", "locked");
    expect_ack(cmd("auth", ",\"mac\":\"0000000000000000\""), "auth", "bad_key");
    bl_auth_mac(BOATLINK_KEY, nonce, mac);
    snprintf(fields, sizeof(fields), ",\"mac\":\"%s\"", mac);
    expect_ack(cmd("auth", fields), "auth", NULL);
    expect_ack(cmd("arm", NULL), "arm", "no_route");   /* signed in: now the real checks */
}

static void test_boat_settings(void)
{
    const char *o;
    TEST_ASSERT_FALSE(boatlink_add_setting("Motor", 0, 100, 50));         /* capitals */
    TEST_ASSERT_FALSE(boatlink_add_setting("id", 0, 100, 50));            /* a protocol field */
    TEST_ASSERT_FALSE(boatlink_add_setting("much_too_long_name", 0, 1, 0));
    TEST_ASSERT_FALSE(boatlink_add_setting("motor_pct", 0, 100, 101));    /* value out of range */
    TEST_ASSERT_TRUE(boatlink_add_setting("motor_pct", 0, 100, 50));
    TEST_ASSERT_TRUE(boatlink_add_setting("smp_m", 1, 500, 10));
    o = update();   /* added while connected: the app is told */
    TEST_ASSERT_NOT_NULL(strstr(o, "{\"t\":\"b_cfg\",\"set\":{\"motor_pct\":50,\"smp_m\":10},"
                                   "\"min\":{\"motor_pct\":0,\"smp_m\":1},\"max\":{\"motor_pct\":100,\"smp_m\":500}}"));

    o = cmd("b_set", ",\"motor_pct\":40,\"other\":1");   /* unknown fields are ignored */
    expect_ack(o, "b_set", NULL);
    TEST_ASSERT_NOT_NULL(strstr(o, "\"set\":{\"motor_pct\":40,\"smp_m\":10}"));
    TEST_ASSERT_EQUAL_INT32(40, boatlink_setting("motor_pct"));

    /* one bad value refuses everything */
    expect_ack(cmd("b_set", ",\"motor_pct\":30,\"smp_m\":0"), "b_set", "bad");
    expect_ack(cmd("b_set", ",\"motor_pct\":2.5"), "b_set", "bad");
    expect_ack(cmd("b_set", ",\"motor_pct\":\"30\""), "b_set", "bad");
    expect_ack(cmd("b_set", ",\"other\":1"), "b_set", "bad");
    TEST_ASSERT_EQUAL_INT32(40, boatlink_setting("motor_pct"));
    TEST_ASSERT_EQUAL_INT32(0, boatlink_setting("nothing"));

    /* a new hello reports them after cal */
    o = send("{\"t\":\"hello\",\"id\":2}");
    TEST_ASSERT_TRUE(strstr(o, "{\"t\":\"cal\"") < strstr(o, "{\"t\":\"b_cfg\""));
    memcpy(nonce, strstr(o, "\"nonce\":\"") + 9, 16);
    char mac[17], fields[64];
    bl_auth_mac(BOATLINK_KEY, nonce, mac);
    snprintf(fields, sizeof(fields), ",\"mac\":\"%s\"", mac);
    expect_ack(cmd("auth", fields), "auth", NULL);
}

static void test_motor_test(void)
{
    const char *o;
    char mac[17], fields[64];
    expect_ack(cmd("m_test", ",\"motor\":\"left\""), "m_test", "unknown");   /* not offered */
    boatlink_allow_motor_test();
    expect_ack(cmd("m_test", ",\"motor\":\"up\""), "m_test", "bad");
    expect_ack(cmd("m_test", NULL), "m_test", "bad");

    o = cmd("m_test", ",\"motor\":\"left\"");
    expect_ack(o, "m_test", NULL);
    TEST_ASSERT_NOT_NULL(strstr(o, "\"what\":\"m_test\",\"text\":\"left\""));
    TEST_ASSERT_EQUAL(1, boatlink_motor_test());
    o = cmd("m_test", ",\"motor\":\"right\"");
    TEST_ASSERT_NOT_NULL(strstr(o, "\"what\":\"m_test\",\"text\":\"right\""));
    TEST_ASSERT_EQUAL(2, boatlink_motor_test());

    /* the time limit counts from the last m_test; the same motor again sends no event */
    fake_ms += BOATLINK_MTEST_MS - 1000;
    o = cmd("m_test", ",\"motor\":\"right\"");
    TEST_ASSERT_NULL(strstr(o, "\"what\":\"m_test\""));
    fake_ms += BOATLINK_MTEST_MS - 1000;
    update();
    TEST_ASSERT_EQUAL(2, boatlink_motor_test());
    fake_ms += 1000;
    TEST_ASSERT_NOT_NULL(strstr(update(), "\"what\":\"m_test\",\"text\":\"off\""));
    TEST_ASSERT_EQUAL(0, boatlink_motor_test());
    expect_ack(cmd("m_test", ",\"motor\":\"off\""), "m_test", NULL);   /* off: always ok */

    /* E-stop ends it, also when already stopped (stopped is disarmed: the test is allowed) */
    cmd("m_test", ",\"motor\":\"left\"");
    o = cmd("estop", NULL);
    TEST_ASSERT_NOT_NULL(strstr(o, "\"what\":\"m_test\",\"text\":\"off\""));
    TEST_ASSERT_EQUAL(0, boatlink_motor_test());
    expect_ack(cmd("m_test", ",\"motor\":\"left\""), "m_test", NULL);
    TEST_ASSERT_NOT_NULL(strstr(cmd("estop", NULL), "\"text\":\"off\""));

    /* any mode change (here stopped -> idle) ends it */
    cmd("m_test", ",\"motor\":\"right\"");
    TEST_ASSERT_NOT_NULL(strstr(cmd("disarm", NULL), "\"text\":\"off\""));
    TEST_ASSERT_EQUAL(BOATLINK_IDLE, boatlink_mode());

    /* a new session (or a lost link) ends it */
    cmd("m_test", ",\"motor\":\"left\"");
    o = send("{\"t\":\"hello\",\"id\":3}");
    TEST_ASSERT_EQUAL(0, boatlink_motor_test());
    memcpy(nonce, strstr(o, "\"nonce\":\"") + 9, 16);
    bl_auth_mac(BOATLINK_KEY, nonce, mac);
    snprintf(fields, sizeof(fields), ",\"mac\":\"%s\"", mac);
    expect_ack(cmd("auth", fields), "auth", NULL);
}

static void test_route_upload_example(void)
{
    upload_route(ROUTE, "12a84a1c");
    const char *o = cmd("route_end", NULL);
    expect_ack(o, "route_end", NULL);
    TEST_ASSERT_NOT_NULL(strstr(o, "\"what\":\"route_stored\",\"text\":\"r12a84a1c\""));
    TEST_ASSERT_NOT_NULL(boatlink_route());
    TEST_ASSERT_EQUAL(2, boatlink_route()->n_wp);
    /* kept in flash: id, newline, text */
    TEST_ASSERT_EQUAL_STRING_LEN("r12a84a1c\n{\"start\"", fake_flash_file("/boatlink_route.txt"), 18);
}

static void test_route_refusals_keep_the_old_route(void)
{
    expect_ack(cmd("route_chunk", ",\"i\":0,\"d\":\"x\""), "route_chunk", "bad");   /* no upload */
    expect_ack(cmd("route_begin", ",\"route\":\"rx\",\"n\":2,\"len\":400,\"crc\":\"12a84a1c\""), "route_begin", "bad");
    expect_ack(cmd("route_begin", ",\"route\":\"rx\",\"n\":2,\"len\":200,\"crc\":\"12A84A1C\""), "route_begin", "bad");
    expect_ack(cmd("route_begin", ",\"route\":\"rx\",\"n\":2,\"len\":200,\"crc\":\"12a84a1c\""), "route_begin", NULL);
    expect_ack(cmd("route_end", NULL), "route_end", "incomplete");
    upload_route(ROUTE, "00000000");
    expect_ack(cmd("route_end", NULL), "route_end", "checksum");
    expect_ack(cmd("route_end", NULL), "route_end", "bad");   /* the upload is over */
    TEST_ASSERT_EQUAL_STRING("r12a84a1c", boatlink_route()->id);
}

static void test_arm_needs_a_fix_or_no_fix_ok(void)
{
    expect_ack(cmd("arm", NULL), "arm", "no_fix");
    const char *o = cmd("arm", ",\"no_fix_ok\":true");
    expect_ack(o, "arm", NULL);
    const char *ev = strstr(o, "\"what\":\"armed\",\"text\":\"no GPS fix\"");
    const char *tel = strstr(o, "\"arm\":\"armed\",\"mode\":\"ready\"");
    TEST_ASSERT_NOT_NULL(ev);
    TEST_ASSERT_NOT_NULL(tel);   /* tel at once after the mode change */
    TEST_ASSERT_TRUE(ev < tel);
    TEST_ASSERT_TRUE(boatlink_armed());
    TEST_ASSERT_FALSE(boatlink_may_drive());   /* armed is not driving */
}

static void test_refused_while_armed(void)
{
    expect_ack(cmd("s_test", NULL), "s_test", "armed");
    expect_ack(cmd("m_test", ",\"motor\":\"left\""), "m_test", "armed");
    expect_ack(cmd("m_test", ",\"motor\":\"off\""), "m_test", NULL);
    TEST_ASSERT_EQUAL(0, boatlink_motor_test());
    expect_ack(cmd("s_get", NULL), "s_get", NULL);
    expect_ack(cmd("route_begin", ",\"route\":\"rx\",\"n\":1,\"len\":10,\"crc\":\"12a84a1c\""), "route_begin", "armed");
    expect_ack(cmd("arm", NULL), "arm", NULL);   /* already armed: ok, nothing changes */
}

static void test_start_records_a_run(void)
{
    size_t len;
    const char *o = cmd("start", NULL);
    expect_ack(o, "start", NULL);
    TEST_ASSERT_NOT_NULL(strstr(o, "\"what\":\"started\",\"text\":\"b0001\""));   /* clock: boot */
    TEST_ASSERT_NOT_NULL(strstr(o, "\"mode\":\"mission\""));
    TEST_ASSERT_TRUE(boatlink_may_drive());
    TEST_ASSERT_EQUAL(0, boatlink_target());
    const char *f = fake_sd_file("/runs/b0001.jsonl", &len);
    TEST_ASSERT_NOT_NULL(f);
    TEST_ASSERT_EQUAL_STRING_LEN("{\"t\":\"run\",\"id\":\"b0001\"", f, 23);
    TEST_ASSERT_NOT_NULL(strstr(f, "{\"t\":\"run_wp\",\"i\":0,\"wp\":[[54.910302,9.781900],[54.910750,9.783120]]}"));
    TEST_ASSERT_NOT_NULL(strstr(f, "{\"t\":\"run_fence\",\"i\":0,\"fence\":[[54.909500,9.781200],"));
    TEST_ASSERT_NOT_NULL(strstr(f, "\"what\":\"started\""));
    TEST_ASSERT_EQUAL_STRING("1", fake_flash_file("/boatlink_runs.txt"));
}

static void test_telemetry_every_half_second_also_on_the_card(void)
{
    size_t before, after;
    fake_sd_file("/runs/b0001.jsonl", &before);
    fake_ms += 500;
    const char *o = update();
    TEST_ASSERT_NOT_NULL(strstr(o, "{\"t\":\"tel\""));
    fake_sd_file("/runs/b0001.jsonl", &after);
    TEST_ASSERT_TRUE(after > before);
    /* out of range the card still gets it */
    fake_disconnect();
    fake_ms += 500;
    update();
    TEST_ASSERT_TRUE(boatlink_may_drive());   /* losing the link changes nothing */
    fake_sd_file("/runs/b0001.jsonl", &before);
    TEST_ASSERT_TRUE(before > after);
}

static void test_new_session_after_reconnect(void)
{
    char mac[17], fields[64];
    fake_connect();
    const char *o = send("{\"t\":\"hello\",\"id\":1}");   /* id 1 again: a new session forgets */
    expect_ack(o, "hello", NULL);
    TEST_ASSERT_NOT_NULL(strstr(o, "\"mode\":\"mission\""));
    TEST_ASSERT_EQUAL_STRING_LEN(nonce, strstr(o, "\"nonce\":\"") + 9, 0);
    TEST_ASSERT_FALSE(strncmp(nonce, strstr(o, "\"nonce\":\"") + 9, 16) == 0);   /* new challenge */
    memcpy(nonce, strstr(o, "\"nonce\":\"") + 9, 16);
    expect_ack(cmd("disarm", NULL), "disarm", "locked");
    bl_auth_mac(BOATLINK_KEY, nonce, mac);
    snprintf(fields, sizeof(fields), ",\"mac\":\"%s\"", mac);
    expect_ack(cmd("auth", fields), "auth", NULL);
}

static void test_runs_list_and_recording_refusal(void)
{
    const char *o = cmd("runs", NULL);
    expect_ack(o, "runs", NULL);
    TEST_ASSERT_NOT_NULL(strstr(o, "{\"t\":\"runs\",\"part\":0,\"parts\":1,\"runs\":[{\"id\":\"b0001\""));
    TEST_ASSERT_NOT_NULL(strstr(o, "\"end_ms\":null"));
    expect_ack(cmd("run_get", ",\"run\":\"b0001\""), "run_get", "recording");
    expect_ack(cmd("run_get", ",\"run\":\"b0077\""), "run_get", "no_run");
    expect_ack(cmd("run_get", ",\"run\":\"../x\""), "run_get", "no_run");
}

static void test_fast_estop_before_the_loop(void)
{
    const char *line = "{\"t\":\"estop\",\"id\":5000}";
    TEST_ASSERT_TRUE(boatlink_may_drive());
    /* The Bluetooth task sees the bytes first: no driving even before boatlink_update(). */
    fake_app_line(line);
    bl_core_rx_sniff((const uint8_t *)line, 9);
    bl_core_rx_sniff((const uint8_t *)line + 9, strlen(line) - 9);   /* split packet */
    TEST_ASSERT_FALSE(boatlink_may_drive());
    const char *o = update();
    expect_ack(o, "estop", NULL);
    TEST_ASSERT_NOT_NULL(strstr(o, "\"what\":\"estop\""));
    TEST_ASSERT_EQUAL(BOATLINK_STOPPED, boatlink_mode());
    TEST_ASSERT_FALSE(boatlink_may_drive());
}

static void test_resent_estop_is_answered_not_redone(void)
{
    const char *o = send("{\"t\":\"estop\",\"id\":5000}");
    expect_ack(o, "estop", NULL);
    TEST_ASSERT_NULL(strstr(o, "\"t\":\"event\""));
    o = send("{\"t\":\"estop\",\"id\":5001}");   /* a new E-stop while stopped: ok, no event */
    expect_ack(o, "estop", NULL);
    TEST_ASSERT_NULL(strstr(o, "\"t\":\"event\""));
}

static void test_run_closed_and_indexed(void)
{
    size_t len;
    char crc_hex[9], want[64];
    const char *f = fake_sd_file("/runs/b0001.jsonl", &len);
    const char *close = line_with(f, "{\"t\":\"run_close\"");
    TEST_ASSERT_NOT_NULL(close);
    TEST_ASSERT_NOT_NULL(strstr(close, "\"why\":\"estop\""));
    TEST_ASSERT_EQUAL('\n', f[len - 1]);
    TEST_ASSERT_EQUAL_STRING_LEN("{\"t\":\"run_close\"", strstr(f, "{\"t\":\"run_close\""), 16);
    TEST_ASSERT_EQUAL_PTR(f + len, strchr(strstr(f, "{\"t\":\"run_close\""), '\n') + 1);   /* last line */

    int lines = 0;
    for (size_t k = 0; k < len; k++) lines += f[k] == '\n';
    snprintf(want, sizeof(want), "\"lines\":%d}", lines - 1);   /* lines before run_close */
    TEST_ASSERT_NOT_NULL(strstr(close, want));

    const char *index = fake_sd_file("/runs/index.jsonl", NULL);
    TEST_ASSERT_NOT_NULL(index);
    bl_crc_hex(crc_of(f, len), crc_hex);
    snprintf(want, sizeof(want), "\"lines\":%d,\"len\":%d,\"crc\":\"%s\",\"done\":true}", lines, (int)len, crc_hex);
    TEST_ASSERT_NOT_NULL_MESSAGE(strstr(index, want), index);
}

/* Download b0001 from piece `from`; returns the joined pieces (static). Output is collected
   over many loops first: on a slow link a line arrives in several parts. */
static const char *download(int from, int *pieces_sent, char *end_line)
{
    static char got[200000], all[400000];
    char fields[64], d[310];
    size_t got_len = 0, all_len = 0;
    const char *end = NULL;
    *pieces_sent = 0;
    snprintf(fields, sizeof(fields), ",\"run\":\"b0001\",\"from\":%d", from);
    const char *o = cmd("run_get", fields);
    for (int loops = 0; loops < 5000; loops++) {
        size_t n = strlen(o);
        memcpy(all + all_len, o, n + 1);
        all_len += n;
        end = strstr(all, "{\"t\":\"run_end\"");
        if (end && strchr(end, '\n')) break;
        o = update();
    }
    TEST_ASSERT_NOT_NULL_MESSAGE(end, "no run_end");
    expect_ack(all, "run_get", NULL);
    const char *p = all;
    while ((p = strstr(p, "{\"t\":\"run_chunk\"")) != NULL) {
        const char *e = strchr(p, '\n');
        bl_jval_t v;
        size_t n;
        TEST_ASSERT_TRUE(bl_json_get(p, (size_t)(e - p), "d", &v));
        TEST_ASSERT_TRUE(bl_jval_str(&v, d, sizeof(d), &n));
        memcpy(got + got_len, d, n);
        got_len += n;
        (*pieces_sent)++;
        p = e;
    }
    strcpy(end_line, line_with(end, "run_end"));
    got[got_len] = '\0';
    return got;
}

static void test_run_download_matches_the_file(void)
{
    size_t len;
    char end[200], want[100], crc_hex[9];
    int sent;
    const char *f = fake_sd_file("/runs/b0001.jsonl", &len);
    int n = (int)((len + 299) / 300);
    const char *got = download(0, &sent, end);
    TEST_ASSERT_EQUAL(n, sent);
    TEST_ASSERT_EQUAL_STRING(f, got);
    bl_crc_hex(crc_of(f, len), crc_hex);
    snprintf(want, sizeof(want), "{\"t\":\"run_end\",\"run\":\"b0001\",\"n\":%d,\"len\":%d,\"crc\":\"%s\"}", n, (int)len, crc_hex);
    TEST_ASSERT_EQUAL_STRING(want, end);

    /* from = the last piece: only that piece, the same run_end */
    download(n - 1, &sent, end);
    TEST_ASSERT_EQUAL(1, sent);
    TEST_ASSERT_EQUAL_STRING(want, end);
    /* from past the end: only run_end */
    download(n + 5, &sent, end);
    TEST_ASSERT_EQUAL(0, sent);
    TEST_ASSERT_EQUAL_STRING(want, end);
}

static void test_download_with_a_slow_link(void)
{
    char end[200];
    int sent;
    size_t len;
    fake_write_max = 37;   /* Bluetooth takes small bites: nothing may be lost */
    const char *got = download(0, &sent, end);
    fake_write_max = 100000;
    TEST_ASSERT_EQUAL_STRING(fake_sd_file("/runs/b0001.jsonl", &len), got);
}

static void test_disarm_from_stopped_and_estop_without_id(void)
{
    const char *o = cmd("disarm", NULL);
    expect_ack(o, "disarm", NULL);
    TEST_ASSERT_NULL(strstr(o, "\"t\":\"event\""));   /* stopped -> idle: no event */
    TEST_ASSERT_EQUAL(BOATLINK_IDLE, boatlink_mode());

    expect_ack(cmd("arm", ",\"no_fix_ok\":true"), "arm", NULL);
    o = send("{\"t\":\"estop\"}");
    TEST_ASSERT_NOT_NULL(strstr(o, "{\"t\":\"error\",\"why\":\"no_id\",\"text\":\"{\\\"t\\\":\\\"estop\\\"}\"}"));
    TEST_ASSERT_NOT_NULL(strstr(o, "\"what\":\"estop\""));   /* done anyway */
    TEST_ASSERT_EQUAL(BOATLINK_STOPPED, boatlink_mode());
    o = send("{\"t\":\"disarm\"}");
    TEST_ASSERT_NOT_NULL(strstr(o, "\"why\":\"no_id\""));
    TEST_ASSERT_EQUAL(BOATLINK_STOPPED, boatlink_mode());   /* other commands without id: not done */
    expect_ack(cmd("disarm", NULL), "disarm", NULL);
}

static void test_bad_lines_never_crash(void)
{
    char longline[400];
    const char *o = send("hello there");
    TEST_ASSERT_NOT_NULL(strstr(o, "{\"t\":\"error\",\"why\":\"bad_json\",\"text\":\"hello there\"}"));
    o = send("{\"x\":1}");
    TEST_ASSERT_NOT_NULL(strstr(o, "\"why\":\"no_type\""));
    memset(longline, 'a', sizeof(longline));
    memcpy(longline, "{\"t\":\"ping\",\"id\":9,\"x\":\"", 24);
    longline[sizeof(longline) - 1] = '\0';
    o = send(longline);
    TEST_ASSERT_NOT_NULL(strstr(o, "{\"t\":\"error\",\"why\":\"too_long\",\"text\":\"{\\\"t\\\":\\\"ping\\\",\\\"id\\\":9,\\\"x\\\":\\\"aaaaaaaaaaaaaaaa\"}"));
    expect_ack(cmd("fly", NULL), "fly", "unknown");
    expect_ack(send("{\"t\":\"ping\",\"id\":77}\r"), "ping", NULL);   /* \r\n line ends */
    /* a line in two packets */
    fake_app_bytes("{\"t\":\"pi", 8);
    TEST_ASSERT_EQUAL_STRING("", update());
    expect_ack(send("ng\",\"id\":78}"), "ping", NULL);
}

static void test_sensor_commands_without_a_sensor(void)
{
    expect_ack(cmd("s_test", NULL), "s_test", "no_sensor");
    expect_ack(cmd("s_read", NULL), "s_read", "no_sensor");
    expect_ack(cmd("s_set", NULL), "s_set", "bad");
    expect_ack(cmd("s_set", ",\"pct\":5"), "s_set", "bad");
    expect_ack(cmd("s_stop", NULL), "s_stop", NULL);
    TEST_ASSERT_FALSE(boatlink_take_sample());
}

static void test_app_time_names_the_run_and_the_fence_stops_it(void)
{
    const char *o;
    expect_ack(cmd("time", ",\"utc\":1796561315320"), "time", NULL);
    TEST_ASSERT_EQUAL_STRING("app", bl_clock_name());
    boatlink_set_position(54.9100, 9.7830, true);   /* inside the fence */
    o = cmd("arm", NULL);
    expect_ack(o, "arm", NULL);
    TEST_ASSERT_NULL(strstr(o, "no GPS fix"));
    o = cmd("start", NULL);
    TEST_ASSERT_NOT_NULL(strstr(o, "\"what\":\"started\",\"text\":\"r261206_124835\""));

    boatlink_set_position(54.9200, 9.7830, true);   /* outside */
    TEST_ASSERT_EQUAL(BOATLINK_STOPPED, boatlink_mode());
    TEST_ASSERT_FALSE(boatlink_may_drive());
    o = update();
    TEST_ASSERT_NOT_NULL(strstr(o, "\"what\":\"fence\""));
    TEST_ASSERT_NOT_NULL(strstr(fake_sd_file("/runs/r261206_124835.jsonl", NULL), "\"why\":\"fence\""));
    expect_ack(cmd("disarm", NULL), "disarm", NULL);
}

static void test_outside_fence_refuses_arm(void)
{
    boatlink_set_position(54.9200, 9.7830, true);
    expect_ack(cmd("arm", NULL), "arm", "outside_fence");
    boatlink_set_position(54.9100, 9.7830, true);
}

static void test_mission_to_the_end_point(void)
{
    const char *o;
    expect_ack(cmd("arm", NULL), "arm", NULL);
    o = cmd("start", NULL);
    TEST_ASSERT_NOT_NULL(strstr(o, "r261206_124835_2"));   /* same second: _2 */
    boatlink_set_target(1);
    TEST_ASSERT_EQUAL(1, boatlink_target());
    boatlink_set_target(7);   /* past the end point: ignored */
    TEST_ASSERT_EQUAL(1, boatlink_target());
    boatlink_set_target(boatlink_route()->n_wp);
    boatlink_mission_done();
    TEST_ASSERT_EQUAL(BOATLINK_IDLE, boatlink_mode());
    o = update();
    TEST_ASSERT_NOT_NULL(strstr(o, "\"what\":\"mission_done\""));
    TEST_ASSERT_NOT_NULL(strstr(fake_sd_file("/runs/r261206_124835_2.jsonl", NULL), "\"why\":\"mission_done\""));
}

static void test_stop_switch_and_gps_time(void)
{
    boatlink_set_gps_time(1796561400000ULL);
    TEST_ASSERT_EQUAL_STRING("gps", bl_clock_name());
    expect_ack(cmd("time", ",\"utc\":1"), "time", NULL);   /* GPS time wins */
    TEST_ASSERT_EQUAL_STRING("gps", bl_clock_name());
    expect_ack(cmd("arm", NULL), "arm", NULL);
    boatlink_stop("switch");
    TEST_ASSERT_EQUAL(BOATLINK_STOPPED, boatlink_mode());
    TEST_ASSERT_NOT_NULL(strstr(update(), "\"what\":\"stopped\",\"text\":\"switch\""));
    expect_ack(cmd("disarm", NULL), "disarm", NULL);
}

static void test_sd_card_removed_and_back(void)
{
    const char *o;
    fake_card_in = false;
    fake_ms += 2100;   /* the card is checked every 2 s */
    o = update();
    TEST_ASSERT_NOT_NULL(strstr(o, "\"what\":\"sd_error\",\"text\":\"card removed\""));
    TEST_ASSERT_FALSE(boatlink_sd_ok());
    expect_ack(cmd("arm", NULL), "arm", "no_sd");
    expect_ack(cmd("run_get", ",\"run\":\"b0001\""), "run_get", "no_sd");
    fake_card_in = true;
    fake_ms += 5100;   /* tried again every 5 s */
    update();
    TEST_ASSERT_TRUE(boatlink_sd_ok());
}

static void test_card_fails_during_a_mission(void)
{
    const char *o;
    size_t len;
    boatlink_set_position(54.9100, 9.7830, true);   /* a fresh fix (the last is > 3 s old) */
    expect_ack(cmd("arm", NULL), "arm", NULL);
    char id[32], path[48], want[48];
    o = cmd("start", NULL);
    const char *started = strstr(o, "\"what\":\"started\",\"text\":\"");
    TEST_ASSERT_NOT_NULL(started);
    sscanf(started + strlen("\"what\":\"started\",\"text\":\""), "%31[a-z0-9_]", id);
    fake_card_in = false;
    fake_ms += 500;
    o = update();
    TEST_ASSERT_NOT_NULL(strstr(o, "\"what\":\"sd_error\""));
    TEST_ASSERT_TRUE(boatlink_may_drive());   /* the boat code decides */
    TEST_ASSERT_NOT_NULL(strstr(o, "\"sd\":false"));
    fake_card_in = true;
    fake_ms += 6000;
    update();
    TEST_ASSERT_FALSE(boatlink_sd_ok());   /* no retries on a mission */
    expect_ack(cmd("disarm", NULL), "disarm", NULL);
    fake_ms += 5100;
    update();
    TEST_ASSERT_TRUE(boatlink_sd_ok());
    /* the run file was left without run_close; at the mount it was added as unfinished */
    snprintf(path, sizeof(path), "/runs/%s.jsonl", id);
    TEST_ASSERT_NOT_NULL(fake_sd_file(path, &len));
    TEST_ASSERT_NULL(strstr(fake_sd_file(path, NULL), "run_close"));
    o = cmd("runs", NULL);
    snprintf(want, sizeof(want), "{\"id\":\"%s\"", id);
    const char *e = line_with(o, want);
    TEST_ASSERT_NOT_NULL(e);
    TEST_ASSERT_NOT_NULL(strstr(strstr(o, want), "\"end_ms\":null"));
    TEST_ASSERT_NOT_NULL(strstr(strstr(o, want), "\"done\":false"));
}

static void test_runs_list_newest_first_in_parts(void)
{
    char path[48], text[64];
    for (int k = 0; k < 14; k++) {   /* plenty of old runs on the card */
        snprintf(path, sizeof(path), "/runs/b%04d.jsonl", 100 + k);
        snprintf(text, sizeof(text), "{\"t\":\"run\",\"id\":\"b%04d\",\"ms\":%d}\n", 100 + k, k);
        fake_sd_put(path, text);
    }
    bl_runs_begin();   /* a new mount adds them as unfinished */
    const char *o = cmd("runs", NULL);
    TEST_ASSERT_NOT_NULL(strstr(o, "\"part\":0,\"parts\":3,\"runs\":[{\"id\":\"b0113\""));   /* newest first */
    TEST_ASSERT_NOT_NULL(strstr(o, "\"part\":2,\"parts\":3"));
    TEST_ASSERT_NULL(strstr(o, "\"part\":3"));
    TEST_ASSERT_NULL(strstr(o, "\"id\":\"b0101\""));   /* only the newest 12 */
    TEST_ASSERT_NOT_NULL(strstr(o, "{\"id\":\"b0102\",\"ms\":2,\"end_ms\":null,\"lines\":1"));
}

int main(void)
{
    UNITY_BEGIN();
    RUN_TEST(test_crc32_check_value);
    RUN_TEST(test_auth_mac_check_value);
    RUN_TEST(test_json_reader);
    RUN_TEST(test_json_writer);
    RUN_TEST(test_route_parse_example);
    RUN_TEST(test_point_in_polygon);
    RUN_TEST(test_run_id_from_utc);

    /* one boat session, in order */
    RUN_TEST(test_boots_idle_and_disarmed);
    RUN_TEST(test_hello_answers_in_order);
    RUN_TEST(test_locked_until_auth);
    RUN_TEST(test_boat_settings);
    RUN_TEST(test_motor_test);
    RUN_TEST(test_route_upload_example);
    RUN_TEST(test_route_refusals_keep_the_old_route);
    RUN_TEST(test_arm_needs_a_fix_or_no_fix_ok);
    RUN_TEST(test_refused_while_armed);
    RUN_TEST(test_start_records_a_run);
    RUN_TEST(test_telemetry_every_half_second_also_on_the_card);
    RUN_TEST(test_new_session_after_reconnect);
    RUN_TEST(test_runs_list_and_recording_refusal);
    RUN_TEST(test_fast_estop_before_the_loop);
    RUN_TEST(test_resent_estop_is_answered_not_redone);
    RUN_TEST(test_run_closed_and_indexed);
    RUN_TEST(test_run_download_matches_the_file);
    RUN_TEST(test_download_with_a_slow_link);
    RUN_TEST(test_disarm_from_stopped_and_estop_without_id);
    RUN_TEST(test_bad_lines_never_crash);
    RUN_TEST(test_sensor_commands_without_a_sensor);
    RUN_TEST(test_app_time_names_the_run_and_the_fence_stops_it);
    RUN_TEST(test_outside_fence_refuses_arm);
    RUN_TEST(test_mission_to_the_end_point);
    RUN_TEST(test_stop_switch_and_gps_time);
    RUN_TEST(test_sd_card_removed_and_back);
    RUN_TEST(test_card_fails_during_a_mission);
    RUN_TEST(test_runs_list_newest_first_in_parts);
    return UNITY_END();
}
