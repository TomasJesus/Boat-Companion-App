/*
 * bl_runs.c - runs on the SD card (PROTOCOL.md 10).
 *
 * A run file is written line by line and flushed every second, so a power cut loses at most
 * the last second. A CRC and a length are kept while writing, so closing a run never reads
 * the file again. Unfinished runs (power cut, card error) are added to the index at the next
 * mount with "done":false.
 */
#include "bl_runs.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "bl_core.h"
#include "bl_crypto.h"
#include "bl_hw.h"
#include "bl_json.h"

#define SD_RETRY_MS   5000   /* try a missing card again this often (not on a mission) */
#define SD_CHECK_MS   2000   /* check that a working card is still there */
#define FLUSH_MS      1000
#define INDEX_LINE    171    /* longest index line we list (4 fit in one "runs" message) */

typedef struct {
    bool on;
    char id[BL_RUN_ID_MAX + 1];
    uint64_t ms;
    uint32_t crc, len, lines;
    bool dirty;               /* written since the last flush */
} rec_t;

typedef struct {
    bool on;
    char id[BL_RUN_ID_MAX + 1];
    uint32_t size, n, i, from, crc;
} download_t;

static bool sd_ok = false;
static uint64_t next_try_ms, next_check_ms, next_flush_ms;
static rec_t rec;
static download_t dl;

bool bl_runs_sd_ok(void) { return sd_ok; }
bool bl_runs_recording(void) { return rec.on; }
const char *bl_runs_current_id(void) { return rec.on ? rec.id : ""; }

static void run_path(const char *id, char out[48])
{
    snprintf(out, 48, "%s/%s.jsonl", BL_RUNS_DIR, id);
}

/* Run ids become file names: letters, digits and "_" only. */
static bool valid_id(const char *id)
{
    size_t n = strlen(id);
    if (n == 0 || n > BL_RUN_ID_MAX) return false;
    for (size_t i = 0; i < n; i++) {
        char c = id[i];
        if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_')) {
            return false;
        }
    }
    return true;
}

/* ------------------------------------------------------------------ card failure */

void bl_runs_stop_download(void)
{
    if (dl.on) bl_hw_sd_read_close(0);
    dl.on = false;
}

static void sd_failed(const char *what)
{
    if (!sd_ok) return;
    sd_ok = false;
    if (rec.on) {
        bl_hw_sd_append_close();   /* the run file stays unfinished on the card */
        rec.on = false;
    }
    bl_runs_stop_download();
    bl_hw_sd_end();
    next_try_ms = bl_hw_uptime_ms() + SD_RETRY_MS;
    bl_event("sd_error", what);
}

/* ------------------------------------------------------------------ reading lines */

/* Calls cb for every line of a file shorter than cap (longer lines are skipped). */
typedef void (*line_cb)(const char *line, size_t len, void *ctx);

static void for_each_line(const char *path, char *line, size_t cap, line_cb cb, void *ctx)
{
    char block[256];
    size_t have = 0;
    bool too_long = false;
    long size, got;

    if (!bl_hw_sd_read_open(1, path, &size)) return;
    while ((got = bl_hw_sd_read(1, block, sizeof(block))) > 0) {
        for (long k = 0; k < got; k++) {
            if (block[k] == '\n') {
                if (!too_long) {
                    line[have] = '\0';
                    cb(line, have, ctx);
                }
                have = 0;
                too_long = false;
            } else if (have + 1 < cap) {
                line[have++] = block[k];
            } else {
                too_long = true;
            }
        }
    }
    bl_hw_sd_read_close(1);
}

/* ------------------------------------------------------------------ unfinished runs */

typedef struct {
    char (*ids)[BL_RUN_ID_MAX + 1];
    int n, cap;
} id_list_t;

static void id_push(id_list_t *l, const char *id)
{
    if (l->n == l->cap) {
        int cap = l->cap ? l->cap * 2 : 16;
        void *p = realloc(l->ids, sizeof(*l->ids) * (size_t)cap);
        if (!p) return;
        l->ids = (char (*)[BL_RUN_ID_MAX + 1])p;
        l->cap = cap;
    }
    strcpy(l->ids[l->n++], id);
}

static bool id_in(const id_list_t *l, const char *id)
{
    for (int i = 0; i < l->n; i++) {
        if (strcmp(l->ids[i], id) == 0) return true;
    }
    return false;
}

static void index_id_cb(const char *line, size_t len, void *ctx)
{
    bl_jval_t v;
    char id[BL_RUN_ID_MAX + 1];
    if (bl_json_is_object(line, len) && bl_json_get(line, len, "id", &v) &&
        bl_jval_str(&v, id, sizeof(id), NULL)) {
        id_push((id_list_t *)ctx, id);
    }
}

static void file_cb(const char *name, long size, void *ctx)
{
    char id[BL_RUN_ID_MAX + 1];
    size_t n = strlen(name);
    (void)size;
    if (n <= 6 || n - 6 > BL_RUN_ID_MAX || strcmp(name + n - 6, ".jsonl") != 0) return;
    memcpy(id, name, n - 6);
    id[n - 6] = '\0';
    if (strcmp(id, "index") != 0 && valid_id(id)) id_push((id_list_t *)ctx, id);
}

/* Length, CRC, lines and the header's ms of a run file left open, as an index line. */
static void add_unfinished(const char *id)
{
    char path[48], block[512], first[256], buf[BL_LINE_BUF];
    size_t first_len = 0;
    bool first_done = false;
    uint32_t crc = 0, len = 0, lines = 0;
    int64_t ms = 0;
    long size, got;
    bl_jval_t v;
    bl_w_t w;

    run_path(id, path);
    if (!bl_hw_sd_read_open(1, path, &size)) return;
    while ((got = bl_hw_sd_read(1, block, sizeof(block))) > 0) {
        crc = bl_crc32(crc, block, (size_t)got);
        len += (uint32_t)got;
        for (long k = 0; k < got; k++) {
            if (block[k] == '\n') {
                lines++;
                first_done = true;
            } else if (!first_done && first_len + 1 < sizeof(first)) {
                first[first_len++] = block[k];
            }
        }
    }
    bl_hw_sd_read_close(1);
    first[first_len] = '\0';
    if (bl_json_is_object(first, first_len) && bl_json_get(first, first_len, "ms", &v)) {
        bl_jval_int(&v, &ms);
    }

    char crc_hex[9];
    bl_crc_hex(crc, crc_hex);
    bl_w_begin(&w, buf, sizeof(buf), NULL);
    bl_w_str(&w, "id", id);
    bl_w_int(&w, "ms", ms);
    bl_w_null(&w, "end_ms");
    bl_w_int(&w, "lines", lines);
    bl_w_int(&w, "len", len);
    bl_w_str(&w, "crc", crc_hex);
    bl_w_bool(&w, "done", false);
    if (bl_w_end(&w)) {
        bl_hw_sd_append_line(BL_RUNS_INDEX, buf);
        snprintf(block, sizeof(block), "BoatLink: unfinished run %s added to the index", id);
        bl_hw_debug(block);
    }
}

static void add_unfinished_runs(void)
{
    id_list_t indexed = { NULL, 0, 0 }, files = { NULL, 0, 0 };
    char line[256];
    for_each_line(BL_RUNS_INDEX, line, sizeof(line), index_id_cb, &indexed);
    bl_hw_sd_list(BL_RUNS_DIR, file_cb, &files);
    for (int i = 0; i < files.n; i++) {
        if (!id_in(&indexed, files.ids[i])) add_unfinished(files.ids[i]);
    }
    free(indexed.ids);
    free(files.ids);
}

/* ------------------------------------------------------------------ mounting */

static bool mount(void)
{
    if (!bl_hw_sd_begin()) return false;
    if (!bl_hw_sd_mkdir(BL_RUNS_DIR)) {
        bl_hw_sd_end();
        return false;
    }
    add_unfinished_runs();
    sd_ok = true;
    next_check_ms = bl_hw_uptime_ms() + SD_CHECK_MS;
    bl_hw_debug("BoatLink: SD card ok");
    return true;
}

void bl_runs_begin(void)
{
    memset(&rec, 0, sizeof(rec));
    memset(&dl, 0, sizeof(dl));
    if (!mount()) bl_hw_debug("BoatLink: no SD card (trying again every 5 s)");
    next_try_ms = bl_hw_uptime_ms() + SD_RETRY_MS;
}

/* ------------------------------------------------------------------ recording */

void bl_run_id_from_utc(uint64_t utc_ms, char out[16])
{
    /* Days since 1970 to a date (H. Hinnant's civil_from_days). */
    int64_t secs = (int64_t)(utc_ms / 1000);
    int64_t days = secs / 86400, rest = secs % 86400;
    days += 719468;
    int64_t era = days / 146097;
    unsigned doe = (unsigned)(days - era * 146097);
    unsigned yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    unsigned doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    unsigned mp = (5 * doy + 2) / 153;
    unsigned day = doy - (153 * mp + 2) / 5 + 1;
    unsigned month = mp < 10 ? mp + 3 : mp - 9;
    int64_t year = (int64_t)yoe + era * 400 + (month <= 2);
    char tmp[48];   /* roomy, so the compiler sees no truncation; the id is 14 characters */
    snprintf(tmp, sizeof(tmp), "r%02u%02u%02u_%02u%02u%02u", (unsigned)(year % 100), month, day,
             (unsigned)(rest / 3600), (unsigned)(rest / 60 % 60), (unsigned)(rest % 60));
    memcpy(out, tmp, 15);
    out[15] = '\0';
}

static void new_run_id(char out[BL_RUN_ID_MAX + 1])
{
    char path[48], base[16], num[16];
    if (bl_clock_known()) {
        bl_run_id_from_utc(bl_now_ms(), base);
        strcpy(out, base);
        for (int k = 2; k < 100; k++) {   /* a second run in the same second: _2, _3, ... */
            run_path(out, path);
            if (!bl_hw_sd_exists(path)) return;
            snprintf(out, BL_RUN_ID_MAX + 1, "%s_%d", base, k);
        }
        return;
    }
    /* No time: b + a counter kept in flash. */
    long n = 0;
    memset(num, 0, sizeof(num));
    if (bl_hw_flash_size(BL_RUN_COUNTER) > 0 && bl_hw_flash_read(BL_RUN_COUNTER, num, sizeof(num) - 1)) {
        n = strtol(num, NULL, 10);
    }
    do {
        n = n % 9999 + 1;
        snprintf(out, BL_RUN_ID_MAX + 1, "b%04ld", n);
        run_path(out, path);
    } while (bl_hw_sd_exists(path));
    snprintf(num, sizeof(num), "%ld", n);
    bl_hw_flash_write(BL_RUN_COUNTER, num, strlen(num));
}

void bl_runs_record(const char *line)
{
    size_t n = strlen(line);
    if (!rec.on) return;
    if (!bl_hw_sd_append(line, n) || !bl_hw_sd_append("\n", 1)) {
        sd_failed("write");
        return;
    }
    rec.crc = bl_crc32(rec.crc, line, n);
    rec.crc = bl_crc32(rec.crc, "\n", 1);
    rec.len += (uint32_t)n + 1;
    rec.lines++;
    rec.dirty = true;
}

/* run_wp / run_fence lines: up to 20 points each. */
static void record_points(const char *type, const char *key, const boatlink_point_t *pts, int n)
{
    char buf[BL_LINE_BUF];
    bl_w_t w;
    for (int i = 0; i < n; i += BL_RUN_POINTS) {
        bl_w_begin(&w, buf, sizeof(buf), type);
        bl_w_int(&w, "i", i);
        bl_w_raw(&w, key, "[");
        for (int k = i; k < n && k < i + BL_RUN_POINTS; k++) {
            if (k > i) bl_w_text(&w, ",");
            bl_w_point(&w, NULL, pts[k].lat_e6, pts[k].lon_e6);
        }
        bl_w_text(&w, "]");
        if (bl_w_end(&w)) bl_runs_record(buf);
    }
}

bool bl_runs_start(const boatlink_route_t *route)
{
    char path[48], buf[BL_LINE_BUF];
    bl_w_t w;

    if (!sd_ok || !route) return false;
    memset(&rec, 0, sizeof(rec));
    new_run_id(rec.id);
    run_path(rec.id, path);
    if (!bl_hw_sd_append_open(path)) {
        sd_failed("open");
        return false;
    }
    rec.on = true;
    rec.ms = bl_now_ms();
    next_flush_ms = bl_hw_uptime_ms() + FLUSH_MS;

    bl_w_begin(&w, buf, sizeof(buf), "run");
    bl_w_str(&w, "id", rec.id);
    bl_w_int(&w, "ms", (int64_t)rec.ms);
    bl_w_str(&w, "clock", bl_clock_name());
    bl_w_str(&w, "route", route->id);
    bl_w_point(&w, "start", route->start.lat_e6, route->start.lon_e6);
    bl_w_point(&w, "end", route->end.lat_e6, route->end.lon_e6);
    bl_w_int(&w, "n_wp", route->n_wp);
    bl_w_int(&w, "n_fence", route->n_fence);
    bl_w_str(&w, "fw", BOATLINK_FW);
    bl_w_int(&w, "boot", bl_boot_id());
    if (bl_w_end(&w)) bl_runs_record(buf);
    record_points("run_wp", "wp", route->wp, route->n_wp);
    record_points("run_fence", "fence", route->fence, route->n_fence);
    return rec.on;
}

void bl_runs_close(const char *why)
{
    char buf[BL_LINE_BUF], crc_hex[9];
    bl_w_t w;
    uint64_t now = bl_now_ms();

    if (!rec.on) return;
    bl_w_begin(&w, buf, sizeof(buf), "run_close");
    bl_w_int(&w, "ms", (int64_t)now);
    bl_w_str(&w, "why", why);
    bl_w_int(&w, "lines", rec.lines);
    if (bl_w_end(&w)) bl_runs_record(buf);
    if (!rec.on) return;   /* the card failed while closing */
    if (!bl_hw_sd_append_flush()) {
        sd_failed("write");
        return;
    }
    bl_hw_sd_append_close();
    rec.on = false;

    bl_crc_hex(rec.crc, crc_hex);
    bl_w_begin(&w, buf, sizeof(buf), NULL);
    bl_w_str(&w, "id", rec.id);
    bl_w_int(&w, "ms", (int64_t)rec.ms);
    bl_w_int(&w, "end_ms", (int64_t)now);
    bl_w_int(&w, "lines", rec.lines);
    bl_w_int(&w, "len", rec.len);
    bl_w_str(&w, "crc", crc_hex);
    bl_w_bool(&w, "done", true);
    if (bl_w_end(&w) && !bl_hw_sd_append_line(BL_RUNS_INDEX, buf)) sd_failed("index");
}

/* ------------------------------------------------------------------ the runs list */

typedef struct {
    char (*ring)[INDEX_LINE];
    int count;          /* lines seen */
} last_lines_t;

static void last_lines_cb(const char *line, size_t len, void *ctx)
{
    last_lines_t *l = (last_lines_t *)ctx;
    if (len >= INDEX_LINE || !bl_json_is_object(line, len)) return;   /* skip broken lines */
    memcpy(l->ring[l->count % BL_RUNS_LISTED], line, len + 1);
    l->count++;
}

void bl_runs_list(void)
{
    char (*entries)[INDEX_LINE] = (char (*)[INDEX_LINE])malloc(INDEX_LINE * (BL_RUNS_LISTED + 1));
    const char *order[BL_RUNS_LISTED];   /* newest first */
    char line[256], buf[BL_LINE_BUF], crc_hex[9];
    last_lines_t last;
    int total = 0;
    bl_w_t w;

    if (!entries) return;
    /* The run being recorded comes first (newest). */
    if (rec.on) {
        bl_crc_hex(rec.crc, crc_hex);
        bl_w_begin(&w, entries[0], INDEX_LINE, NULL);
        bl_w_str(&w, "id", rec.id);
        bl_w_int(&w, "ms", (int64_t)rec.ms);
        bl_w_null(&w, "end_ms");
        bl_w_int(&w, "lines", rec.lines);
        bl_w_int(&w, "len", rec.len);
        bl_w_str(&w, "crc", crc_hex);
        bl_w_bool(&w, "done", false);
        if (bl_w_end(&w)) order[total++] = entries[0];
    }
    /* Then the index, newest (last line) first. */
    if (sd_ok) {
        last.ring = entries + 1;
        last.count = 0;
        for_each_line(BL_RUNS_INDEX, line, sizeof(line), last_lines_cb, &last);
        for (int k = 0; k < last.count && total < BL_RUNS_LISTED; k++) {
            order[total++] = last.ring[(last.count - 1 - k) % BL_RUNS_LISTED];
        }
    }

    int parts = total ? (total + BL_RUNS_PER_MSG - 1) / BL_RUNS_PER_MSG : 1;
    for (int part = 0; part < parts; part++) {
        bl_w_begin(&w, buf, sizeof(buf), "runs");
        bl_w_int(&w, "part", part);
        bl_w_int(&w, "parts", parts);
        bl_w_raw(&w, "runs", "[");
        for (int k = part * BL_RUNS_PER_MSG; k < total && k < (part + 1) * BL_RUNS_PER_MSG; k++) {
            if (k > part * BL_RUNS_PER_MSG) bl_w_text(&w, ",");
            bl_w_text(&w, order[k]);
        }
        bl_w_text(&w, "]");
        if (bl_w_end(&w)) bl_send(buf);
    }
    free(entries);
}

/* ------------------------------------------------------------------ downloads */

const char *bl_runs_get(const char *id, int64_t from)
{
    char path[48];
    long size;

    if (!sd_ok) return "no_sd";
    if (!id || !valid_id(id)) return "no_run";
    run_path(id, path);
    if (rec.on && strcmp(id, rec.id) == 0) return "recording";
    if (!bl_hw_sd_exists(path)) return "no_run";
    if (from < 0) return "bad";

    bl_runs_stop_download();   /* a new request replaces one still going out */
    if (!bl_hw_sd_read_open(0, path, &size)) return "no_run";
    memset(&dl, 0, sizeof(dl));
    dl.on = true;
    strcpy(dl.id, id);
    dl.size = (uint32_t)size;
    dl.n = (dl.size + BL_RUN_PIECE - 1) / BL_RUN_PIECE;
    dl.from = from > (int64_t)dl.n ? dl.n : (uint32_t)from;
    return NULL;
}

/* Send what Bluetooth takes: pieces before `from` are only read (for the CRC). */
static void download_step(void)
{
    char piece[BL_RUN_PIECE], buf[BL_LINE_BUF], crc_hex[9];
    bl_w_t w;
    int sent = 0, skipped = 0;

    while (dl.on && sent < 6 && skipped < 64) {
        if (!bl_out_room(BL_OUT_LINE + 2)) return;
        if (dl.i >= dl.n) {
            bl_crc_hex(dl.crc, crc_hex);
            bl_w_begin(&w, buf, sizeof(buf), "run_end");
            bl_w_str(&w, "run", dl.id);
            bl_w_int(&w, "n", dl.n);
            bl_w_int(&w, "len", dl.size);
            bl_w_str(&w, "crc", crc_hex);
            if (bl_w_end(&w)) bl_send(buf);
            bl_runs_stop_download();
            return;
        }
        uint32_t want = dl.size - dl.i * BL_RUN_PIECE;
        if (want > BL_RUN_PIECE) want = BL_RUN_PIECE;
        uint32_t have = 0;
        while (have < want) {
            long got = bl_hw_sd_read(0, piece + have, want - have);
            if (got <= 0) {
                bl_hw_debug("BoatLink: run download stopped (read error)");
                bl_runs_stop_download();
                return;
            }
            have += (uint32_t)got;
        }
        dl.crc = bl_crc32(dl.crc, piece, want);
        if (dl.i >= dl.from) {
            bl_w_begin(&w, buf, sizeof(buf), "run_chunk");
            bl_w_str(&w, "run", dl.id);
            bl_w_int(&w, "i", dl.i);
            bl_w_int(&w, "n", dl.n);
            bl_w_strn(&w, "d", piece, want);
            if (!bl_w_end(&w)) {   /* only with non-ASCII bytes in the file (a damaged card) */
                bl_hw_debug("BoatLink: run download stopped (piece too long)");
                bl_runs_stop_download();
                return;
            }
            bl_send(buf);
            sent++;
        } else {
            skipped++;
        }
        dl.i++;
    }
}

/* ------------------------------------------------------------------ the loop */

void bl_runs_update(void)
{
    uint64_t now = bl_hw_uptime_ms();

    if (!sd_ok) {
        if (!bl_on_mission() && now >= next_try_ms) {
            next_try_ms = now + SD_RETRY_MS;
            mount();
        }
        return;
    }
    if (rec.on && rec.dirty && now >= next_flush_ms) {
        next_flush_ms = now + FLUSH_MS;
        rec.dirty = false;
        if (!bl_hw_sd_append_flush()) {
            sd_failed("write");
            return;
        }
    }
    if (now >= next_check_ms) {
        next_check_ms = now + SD_CHECK_MS;
        if (!bl_hw_sd_check()) {
            sd_failed("card removed");
            return;
        }
    }
    if (dl.on) download_step();
}
