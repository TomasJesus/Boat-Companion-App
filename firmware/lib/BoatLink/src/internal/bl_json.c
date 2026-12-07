/*
 * bl_json.c - see bl_json.h. A strict little scanner: what it accepts is valid JSON.
 */
#include "bl_json.h"

#include <string.h>

#define MAX_DEPTH 16  /* nested objects / arrays; protocol messages use 3 */

/* ------------------------------------------------------------------ reader */

static const char *skip_ws(const char *p, const char *end)
{
    while (p < end && (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n')) p++;
    return p;
}

static bool is_hex(char c)
{
    return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
}

/* p at the opening quote. Returns the position after the closing quote, or NULL. */
static const char *skip_string(const char *p, const char *end)
{
    p++;
    while (p < end) {
        unsigned char c = (unsigned char)*p;
        if (c == '"') return p + 1;
        if (c < 0x20 || c >= 0x80) return NULL;  /* control characters / not ASCII */
        if (c == '\\') {
            p++;
            if (p >= end) return NULL;
            if (*p == 'u') {
                if (end - p < 5 || !is_hex(p[1]) || !is_hex(p[2]) || !is_hex(p[3]) || !is_hex(p[4])) return NULL;
                p += 4;
            } else if (!strchr("\"\\/bfnrt", *p)) {
                return NULL;
            }
        }
        p++;
    }
    return NULL;
}

static const char *skip_digits(const char *p, const char *end, bool *any)
{
    *any = false;
    while (p < end && *p >= '0' && *p <= '9') {
        p++;
        *any = true;
    }
    return p;
}

static const char *skip_number(const char *p, const char *end)
{
    bool any;
    if (p < end && *p == '-') p++;
    if (p < end && *p == '0') {
        p++;
    } else {
        p = skip_digits(p, end, &any);
        if (!any) return NULL;
    }
    if (p < end && *p == '.') {
        p = skip_digits(p + 1, end, &any);
        if (!any) return NULL;
    }
    if (p < end && (*p == 'e' || *p == 'E')) {
        p++;
        if (p < end && (*p == '+' || *p == '-')) p++;
        p = skip_digits(p, end, &any);
        if (!any) return NULL;
    }
    return p;
}

static const char *skip_literal(const char *p, const char *end, const char *word)
{
    size_t n = strlen(word);
    if ((size_t)(end - p) < n || memcmp(p, word, n) != 0) return NULL;
    return p + n;
}

static const char *skip_value(const char *p, const char *end, int depth);

static const char *skip_container(const char *p, const char *end, int depth, bool object)
{
    char close = object ? '}' : ']';
    if (depth > MAX_DEPTH) return NULL;
    p = skip_ws(p + 1, end);
    if (p < end && *p == close) return p + 1;
    for (;;) {
        if (object) {
            if (p >= end || *p != '"') return NULL;
            p = skip_string(p, end);
            if (!p) return NULL;
            p = skip_ws(p, end);
            if (p >= end || *p != ':') return NULL;
            p = skip_ws(p + 1, end);
        }
        p = skip_value(p, end, depth + 1);
        if (!p) return NULL;
        p = skip_ws(p, end);
        if (p >= end) return NULL;
        if (*p == close) return p + 1;
        if (*p != ',') return NULL;
        p = skip_ws(p + 1, end);
    }
}

static const char *skip_value(const char *p, const char *end, int depth)
{
    if (p >= end) return NULL;
    switch (*p) {
    case '"': return skip_string(p, end);
    case '{': return skip_container(p, end, depth, true);
    case '[': return skip_container(p, end, depth, false);
    case 't': return skip_literal(p, end, "true");
    case 'f': return skip_literal(p, end, "false");
    case 'n': return skip_literal(p, end, "null");
    default:  return skip_number(p, end);
    }
}

static bl_jtype_t type_of(char c)
{
    switch (c) {
    case '"': return BL_J_STR;
    case '{': return BL_J_OBJ;
    case '[': return BL_J_ARR;
    case 't': return BL_J_TRUE;
    case 'f': return BL_J_FALSE;
    case 'n': return BL_J_NULL;
    default:  return BL_J_NUM;
    }
}

bool bl_json_is_object(const char *s, size_t n)
{
    const char *end = s + n;
    const char *p = skip_ws(s, end);
    if (p >= end || *p != '{') return false;
    p = skip_value(p, end, 0);
    return p && skip_ws(p, end) == end;
}

bool bl_json_get(const char *obj, size_t n, const char *key, bl_jval_t *out)
{
    const char *end = obj + n;
    const char *p = skip_ws(obj, end);
    size_t klen = strlen(key);
    if (p >= end || *p != '{') return false;
    p = skip_ws(p + 1, end);
    while (p < end && *p == '"') {
        const char *kend = skip_string(p, end);
        const char *v;
        if (!kend) return false;
        bool match = (size_t)(kend - p - 2) == klen && memcmp(p + 1, key, klen) == 0;
        p = skip_ws(kend, end);
        if (p >= end || *p != ':') return false;
        v = skip_ws(p + 1, end);
        p = skip_value(v, end, 1);
        if (!p) return false;
        if (match) {
            out->p = v;
            out->n = (size_t)(p - v);
            out->type = type_of(*v);
            return true;
        }
        p = skip_ws(p, end);
        if (p < end && *p == ',') p = skip_ws(p + 1, end);
    }
    return false;
}

bool bl_jval_int(const bl_jval_t *v, int64_t *out)
{
    const char *p = v->p, *end = v->p + v->n;
    bool neg = false;
    uint64_t x = 0;
    if (v->type != BL_J_NUM || p >= end) return false;
    if (*p == '-') {
        neg = true;
        p++;
    }
    if (p >= end) return false;
    while (p < end) {
        if (*p < '0' || *p > '9') return false;  /* a fraction or exponent: not a whole number */
        if (x > (uint64_t)INT64_MAX / 10) return false;
        x = x * 10 + (uint64_t)(*p - '0');
        if (x > (uint64_t)INT64_MAX) return false;
        p++;
    }
    *out = neg ? -(int64_t)x : (int64_t)x;
    return true;
}

static int hex_val(char c)
{
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    return c - 'A' + 10;
}

bool bl_jval_str(const bl_jval_t *v, char *buf, size_t cap, size_t *len)
{
    const char *p, *end;
    size_t n = 0;
    if (v->type != BL_J_STR || v->n < 2 || cap == 0) return false;
    p = v->p + 1;
    end = v->p + v->n - 1;  /* the closing quote */
    while (p < end) {
        char c = *p++;
        if (c == '\\') {
            char e = *p++;
            switch (e) {
            case 'b': c = '\b'; break;
            case 'f': c = '\f'; break;
            case 'n': c = '\n'; break;
            case 'r': c = '\r'; break;
            case 't': c = '\t'; break;
            case 'u': {
                int code = (hex_val(p[0]) << 12) | (hex_val(p[1]) << 8) | (hex_val(p[2]) << 4) | hex_val(p[3]);
                if (code >= 0x80 || code == 0) return false;  /* ASCII only (section 3) */
                c = (char)code;
                p += 4;
                break;
            }
            default: c = e; break;  /* \" \\ \/ */
            }
        }
        if (n + 1 >= cap) return false;
        buf[n++] = c;
    }
    buf[n] = '\0';
    if (len) *len = n;
    return true;
}

bool bl_jarr_next(const bl_jval_t *arr, const char **pos, bl_jval_t *item)
{
    const char *end = arr->p + arr->n - 1;  /* the closing bracket */
    const char *p = *pos ? *pos : arr->p + 1;
    const char *after;
    if (arr->type != BL_J_ARR) return false;
    p = skip_ws(p, end);
    if (p >= end) return false;
    after = skip_value(p, end, 1);
    if (!after) return false;
    item->p = p;
    item->n = (size_t)(after - p);
    item->type = type_of(*p);
    p = skip_ws(after, end);
    if (p < end && *p == ',') p++;
    *pos = p;
    return true;
}

bool bl_jval_e6(const bl_jval_t *v, int32_t *out)
{
    const char *p = v->p, *end = v->p + v->n;
    bool neg = false;
    int64_t whole = 0, frac = 0;
    int int_digits = 0, frac_digits = 0;
    if (v->type != BL_J_NUM) return false;
    if (p < end && *p == '-') {
        neg = true;
        p++;
    }
    while (p < end && *p >= '0' && *p <= '9') {
        whole = whole * 10 + (*p++ - '0');
        if (++int_digits > 3) return false;
    }
    if (int_digits == 0) return false;
    if (p < end && *p == '.') {
        p++;
        while (p < end && *p >= '0' && *p <= '9') {
            int d = *p++ - '0';
            if (frac_digits < 6) frac = frac * 10 + d;
            else if (frac_digits == 6 && d >= 5) frac++;  /* round on the 7th decimal */
            frac_digits++;
        }
    }
    if (p != end) return false;  /* an exponent: not how routes are written */
    while (frac_digits < 6) {
        frac *= 10;
        frac_digits++;
    }
    whole = whole * 1000000 + frac;
    if (whole > 180000000) return false;
    *out = (int32_t)(neg ? -whole : whole);
    return true;
}

/* ------------------------------------------------------------------ writer */

static void put(bl_w_t *w, const char *s, size_t n)
{
    if (!w->ok) return;
    if (w->len + n + 1 > w->cap) {  /* +1: always room for the '\0' */
        w->ok = false;
        return;
    }
    memcpy(w->buf + w->len, s, n);
    w->len += n;
    w->buf[w->len] = '\0';
}

void bl_w_text(bl_w_t *w, const char *s)
{
    put(w, s, strlen(s));
}

static void put_escaped(bl_w_t *w, const char *s, size_t n)
{
    static const char HEX[] = "0123456789abcdef";
    put(w, "\"", 1);
    for (size_t i = 0; i < n; i++) {
        unsigned char c = (unsigned char)s[i];
        if (c == '"' || c == '\\') {
            char e[2] = { '\\', (char)c };
            put(w, e, 2);
        } else if (c == '\n') {
            put(w, "\\n", 2);
        } else if (c == '\r') {
            put(w, "\\r", 2);
        } else if (c == '\t') {
            put(w, "\\t", 2);
        } else if (c < 0x20 || c >= 0x7f) {  /* everything else outside printable ASCII */
            char e[6] = { '\\', 'u', '0', '0', HEX[c >> 4], HEX[c & 0xF] };
            put(w, e, 6);
        } else {
            put(w, (const char *)&s[i], 1);
        }
    }
    put(w, "\"", 1);
}

static void put_key(bl_w_t *w, const char *key)
{
    if (!key) return;
    if (!w->first) put(w, ",", 1);
    w->first = false;
    put_escaped(w, key, strlen(key));
    put(w, ":", 1);
}

void bl_w_begin(bl_w_t *w, char *buf, size_t cap, const char *type)
{
    w->buf = buf;
    w->cap = cap;
    w->len = 0;
    w->ok = cap > 0;
    w->first = true;
    if (cap > 0) buf[0] = '\0';
    put(w, "{", 1);
    if (type) bl_w_str(w, "t", type);
}

void bl_w_strn(bl_w_t *w, const char *key, const char *value, size_t n)
{
    put_key(w, key);
    put_escaped(w, value, n);
}

void bl_w_str(bl_w_t *w, const char *key, const char *value)
{
    if (!value) {
        bl_w_null(w, key);
        return;
    }
    bl_w_strn(w, key, value, strlen(value));
}

static void put_int(bl_w_t *w, int64_t value)
{
    char tmp[24];
    int n = 0;
    uint64_t x = value < 0 ? (uint64_t)(-(value + 1)) + 1 : (uint64_t)value;
    do {
        tmp[n++] = (char)('0' + x % 10);
        x /= 10;
    } while (x);
    if (value < 0) tmp[n++] = '-';
    while (n) put(w, &tmp[--n], 1);
}

void bl_w_int(bl_w_t *w, const char *key, int64_t value)
{
    put_key(w, key);
    put_int(w, value);
}

void bl_w_bool(bl_w_t *w, const char *key, bool value)
{
    put_key(w, key);
    bl_w_text(w, value ? "true" : "false");
}

void bl_w_null(bl_w_t *w, const char *key)
{
    put_key(w, key);
    bl_w_text(w, "null");
}

void bl_w_dec1(bl_w_t *w, const char *key, int32_t tenths)
{
    char d[2] = { 0, 0 };
    put_key(w, key);
    if (tenths < 0) {
        put(w, "-", 1);
        tenths = -tenths;
    }
    put_int(w, tenths / 10);
    put(w, ".", 1);
    d[0] = (char)('0' + tenths % 10);
    put(w, d, 1);
}

void bl_w_e6(bl_w_t *w, int32_t e6)
{
    char frac[7];
    int64_t x = e6;
    if (x < 0) {
        put(w, "-", 1);
        x = -x;
    }
    put_int(w, x / 1000000);
    x %= 1000000;
    for (int i = 5; i >= 0; i--) {
        frac[i] = (char)('0' + x % 10);
        x /= 10;
    }
    frac[6] = '\0';
    put(w, ".", 1);
    put(w, frac, 6);
}

void bl_w_point(bl_w_t *w, const char *key, int32_t lat_e6, int32_t lon_e6)
{
    put_key(w, key);
    put(w, "[", 1);
    bl_w_e6(w, lat_e6);
    put(w, ",", 1);
    bl_w_e6(w, lon_e6);
    put(w, "]", 1);
}

void bl_w_u16s(bl_w_t *w, const char *key, const uint16_t *v, int n)
{
    put_key(w, key);
    put(w, "[", 1);
    for (int i = 0; i < n; i++) {
        if (i) put(w, ",", 1);
        put_int(w, v[i]);
    }
    put(w, "]", 1);
}

void bl_w_i16s(bl_w_t *w, const char *key, const int16_t *v, int n)
{
    put_key(w, key);
    put(w, "[", 1);
    for (int i = 0; i < n; i++) {
        if (i) put(w, ",", 1);
        put_int(w, v[i]);
    }
    put(w, "]", 1);
}

void bl_w_raw(bl_w_t *w, const char *key, const char *json)
{
    put_key(w, key);
    bl_w_text(w, json);
}

const char *bl_w_end(bl_w_t *w)
{
    put(w, "}", 1);
    return w->ok ? w->buf : NULL;
}
