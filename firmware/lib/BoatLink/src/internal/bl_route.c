/*
 * bl_route.c - route upload, checks and storage (PROTOCOL.md 8).
 * Points are kept as whole millionths of a degree, so the geofence check needs no floats.
 */
#include "bl_route.h"

#include <stdlib.h>
#include <string.h>

#include "bl_crypto.h"
#include "bl_hw.h"
#include "bl_json.h"

/* ------------------------------------------------------------------ state */

typedef struct {
    bool active;
    char id[BL_ROUTE_ID_MAX + 1];
    uint32_t n, len, crc;
    char *text;       /* len bytes, piece i at i * 160 */
    uint8_t *got;     /* per piece: 0 missing, else its length + 1 (at most 161) */
} upload_t;

static upload_t up;
static boatlink_route_t route;     /* the stored route */
static bool have_route = false;

void bl_route_cancel_upload(void)
{
    free(up.text);
    free(up.got);
    memset(&up, 0, sizeof(up));
}

const boatlink_route_t *bl_route_get(void)
{
    return have_route ? &route : NULL;
}

/* ------------------------------------------------------------------ geometry */

bool bl_point_in_polygon(int32_t lat_e6, int32_t lon_e6, const boatlink_point_t *poly, int n)
{
    /* Ray casting as in the app (sim/geo.py): count crossings of a line going east. */
    bool inside = false;
    for (int i = 0, j = n - 1; i < n; j = i++) {
        int64_t yi = poly[i].lat_e6, yj = poly[j].lat_e6;
        int64_t xi = poly[i].lon_e6, xj = poly[j].lon_e6;
        if ((yi > lat_e6) != (yj > lat_e6)) {
            /* lon < xi + (lat - yi) * (xj - xi) / (yj - yi), multiplied out (no division) */
            int64_t den = yj - yi;
            int64_t num = ((int64_t)lat_e6 - yi) * (xj - xi);
            int64_t lhs = ((int64_t)lon_e6 - xi) * den;
            if (den > 0 ? lhs < num : lhs > num) inside = !inside;
        }
    }
    return inside;
}

bool bl_route_inside(int32_t lat_e6, int32_t lon_e6)
{
    return have_route && bl_point_in_polygon(lat_e6, lon_e6, route.fence, route.n_fence);
}

/* ------------------------------------------------------------------ parsing */

static bool parse_point(const bl_jval_t *v, boatlink_point_t *p)
{
    const char *pos = NULL;
    bl_jval_t a, b, extra;
    if (v->type != BL_J_ARR) return false;
    if (!bl_jarr_next(v, &pos, &a) || !bl_jarr_next(v, &pos, &b)) return false;
    if (bl_jarr_next(v, &pos, &extra)) return false;    /* exactly two numbers */
    if (!bl_jval_e6(&a, &p->lat_e6) || !bl_jval_e6(&b, &p->lon_e6)) return false;
    return p->lat_e6 >= -90000000 && p->lat_e6 <= 90000000;
}

/* Count the points of an array, or -1 if one is not a point. */
static int count_points(const bl_jval_t *arr)
{
    const char *pos = NULL;
    bl_jval_t item;
    boatlink_point_t p;
    int n = 0;
    if (arr->type != BL_J_ARR) return -1;
    while (bl_jarr_next(arr, &pos, &item)) {
        if (!parse_point(&item, &p)) return -1;
        n++;
    }
    return n;
}

static void fill_points(const bl_jval_t *arr, boatlink_point_t *out)
{
    const char *pos = NULL;
    bl_jval_t item;
    while (bl_jarr_next(arr, &pos, &item)) parse_point(&item, out++);
}

void bl_route_free(boatlink_route_t *r)
{
    free((void *)r->wp);   /* wp and fence share one block, wp first */
    memset(r, 0, sizeof(*r));
}

const char *bl_route_parse(const char *text, size_t len, boatlink_route_t *out)
{
    bl_jval_t v_start, v_end, v_wp, v_fence;
    boatlink_point_t *pts;
    int n_wp, n_fence;

    memset(out, 0, sizeof(*out));
    if (!bl_json_is_object(text, len)) return "bad";
    if (!bl_json_get(text, len, "start", &v_start) || !parse_point(&v_start, &out->start)) return "bad";
    if (!bl_json_get(text, len, "end", &v_end) || !parse_point(&v_end, &out->end)) return "bad";
    if (!bl_json_get(text, len, "wp", &v_wp) || (n_wp = count_points(&v_wp)) < 0) return "bad";
    if (!bl_json_get(text, len, "fence", &v_fence) || (n_fence = count_points(&v_fence)) < 3) return "bad";

    pts = (boatlink_point_t *)malloc(sizeof(boatlink_point_t) * (size_t)(n_wp + n_fence));
    if (!pts) return "too_big";
    fill_points(&v_wp, pts);
    fill_points(&v_fence, pts + n_wp);
    out->wp = pts;
    out->n_wp = n_wp;
    out->fence = pts + n_wp;
    out->n_fence = n_fence;

    /* The boat's own check: start, end and every waypoint inside the geofence. */
    bool ok = bl_point_in_polygon(out->start.lat_e6, out->start.lon_e6, out->fence, n_fence) &&
              bl_point_in_polygon(out->end.lat_e6, out->end.lon_e6, out->fence, n_fence);
    for (int i = 0; ok && i < n_wp; i++) {
        ok = bl_point_in_polygon(pts[i].lat_e6, pts[i].lon_e6, out->fence, n_fence);
    }
    if (!ok) {
        bl_route_free(out);
        return "bad";
    }
    return NULL;
}

/* ------------------------------------------------------------------ flash */

static void save_to_flash(const char *id, const char *text, size_t len)
{
    size_t id_len = strlen(id);
    char *file = (char *)malloc(id_len + 1 + len);
    bool ok = false;
    if (file) {
        memcpy(file, id, id_len);
        file[id_len] = '\n';
        memcpy(file + id_len + 1, text, len);
        ok = bl_hw_flash_write(BL_ROUTE_FILE, file, id_len + 1 + len);
        free(file);
    }
    if (!ok) bl_hw_debug("BoatLink: could not save the route in flash (kept until restart)");
}

void bl_route_load(void)
{
    long size = bl_hw_flash_size(BL_ROUTE_FILE);
    char *file, *nl;
    boatlink_route_t r;

    if (size <= 0) return;
    file = (char *)malloc((size_t)size + 1);
    if (!file) return;
    if (bl_hw_flash_read(BL_ROUTE_FILE, file, (size_t)size + 1)) {
        file[size] = '\0';
        nl = strchr(file, '\n');
        if (nl && nl - file <= BL_ROUTE_ID_MAX && nl > file &&
            bl_route_parse(nl + 1, (size_t)(size - (nl + 1 - file)), &r) == NULL) {
            memcpy(r.id, file, (size_t)(nl - file));
            r.id[nl - file] = '\0';
            route = r;
            have_route = true;
            bl_hw_debug("BoatLink: route loaded from flash");
        } else {
            bl_hw_debug("BoatLink: the route in flash is unusable: no route");
        }
    }
    free(file);
}

/* ------------------------------------------------------------------ commands */

static bool parse_crc(const char *hex, uint32_t *out)
{
    uint32_t v = 0;
    if (strlen(hex) != 8) return false;
    for (int i = 0; i < 8; i++) {
        char c = hex[i];
        int d = (c >= '0' && c <= '9') ? c - '0' : (c >= 'a' && c <= 'f') ? c - 'a' + 10 : -1;
        if (d < 0) return false;
        v = (v << 4) | (uint32_t)d;
    }
    *out = v;
    return true;
}

const char *bl_route_cmd_begin(const char *id, int64_t n, int64_t len, const char *crc_hex)
{
    uint32_t crc;
    size_t id_len = id ? strlen(id) : 0;
    /* n <= len: every piece holds at least one byte (also keeps the piece list small) */
    if (id_len == 0 || id_len > BL_ROUTE_ID_MAX || n < 1 || len < 1 || n > len ||
        len > n * BL_ROUTE_PIECE || len > 0x7FFFFFFF || !crc_hex || !parse_crc(crc_hex, &crc)) {
        return "bad";
    }
    bl_route_cancel_upload();   /* a new upload replaces one in progress */
    up.text = (char *)calloc((size_t)len + 1, 1);
    up.got = (uint8_t *)calloc((size_t)n, 1);
    if (!up.text || !up.got) {
        bl_route_cancel_upload();
        return "too_big";
    }
    memcpy(up.id, id, id_len + 1);
    up.n = (uint32_t)n;
    up.len = (uint32_t)len;
    up.crc = crc;
    up.active = true;
    return NULL;
}

const char *bl_route_cmd_chunk(int64_t i, const char *d, size_t d_len)
{
    if (!up.active || i < 0 || i >= (int64_t)up.n || d_len > BL_ROUTE_PIECE) return "bad";
    if ((uint64_t)i * BL_ROUTE_PIECE + d_len > up.len) return "bad";   /* past the end */
    memcpy(up.text + i * BL_ROUTE_PIECE, d, d_len);
    up.got[i] = (uint8_t)(d_len + 1);
    return NULL;
}

const char *bl_route_cmd_end(void)
{
    uint32_t total = 0;
    boatlink_route_t r;
    const char *why;

    if (!up.active) return "bad";
    for (uint32_t i = 0; i < up.n; i++) {
        if (!up.got[i]) {
            bl_route_cancel_upload();
            return "incomplete";
        }
        total += up.got[i] - 1u;
    }
    /* Short pieces leave gaps (zeros) in the text: the length or the CRC then differ. */
    if (total != up.len || bl_crc32(0, up.text, up.len) != up.crc) {
        bl_route_cancel_upload();
        return "checksum";
    }
    why = bl_route_parse(up.text, up.len, &r);
    if (why) {
        bl_route_cancel_upload();
        return why;
    }
    memcpy(r.id, up.id, sizeof(r.id));
    save_to_flash(r.id, up.text, up.len);
    if (have_route) bl_route_free(&route);
    route = r;
    have_route = true;
    bl_route_cancel_upload();
    return NULL;
}
