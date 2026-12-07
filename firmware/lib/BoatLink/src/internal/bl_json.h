/*
 * bl_json.h - just enough JSON for the protocol (PROTOCOL.md section 3).
 *
 * Reader: checks that a line is one JSON object and finds the value of a top-level key as a
 * span of the line (nothing is copied or allocated). Writer: builds one compact ASCII line in
 * a fixed buffer; if the buffer is too small the line is marked bad instead of cut.
 * Plain C, no board calls.
 */
#ifndef BL_JSON_H
#define BL_JSON_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* ------------------------------------------------------------------ reader */

typedef enum { BL_J_NONE = 0, BL_J_STR, BL_J_NUM, BL_J_TRUE, BL_J_FALSE, BL_J_NULL, BL_J_OBJ, BL_J_ARR } bl_jtype_t;

typedef struct {
    const char *p;    /* first character of the value (the quote of a string, '[' of an array) */
    size_t n;         /* its length */
    bl_jtype_t type;
} bl_jval_t;

/* True if s[0..n) is exactly one JSON object (spaces around it allowed). */
bool bl_json_is_object(const char *s, size_t n);

/* The value of a top-level key of a checked object. False if the key is not there. */
bool bl_json_get(const char *obj, size_t n, const char *key, bl_jval_t *out);

/* A whole number (no fraction, no exponent) that fits in int64. */
bool bl_jval_int(const bl_jval_t *v, int64_t *out);

/* A string, unescaped into buf (with '\0'). False if it is not a string, does not fit, or
   holds a character outside ASCII. *len (may be NULL) gets its length. */
bool bl_jval_str(const bl_jval_t *v, char *buf, size_t cap, size_t *len);

/* Array items one by one: *pos starts at NULL; true while there is another item. */
bool bl_jarr_next(const bl_jval_t *arr, const char **pos, bl_jval_t *item);

/* A number in degrees to millionths of a degree (rounded). False if it is not a plain
   decimal number or is outside -180..180. */
bool bl_jval_e6(const bl_jval_t *v, int32_t *out);

/* ------------------------------------------------------------------ writer */

typedef struct {
    char *buf;
    size_t cap;
    size_t len;
    bool ok;      /* false once something did not fit */
    bool first;   /* no field written yet */
} bl_w_t;

/* Start a line: {"t":"type"  (type NULL: just "{"). */
void bl_w_begin(bl_w_t *w, char *buf, size_t cap, const char *type);

/* Fields. key NULL writes a bare value (inside arrays written with bl_w_raw). */
void bl_w_str(bl_w_t *w, const char *key, const char *value);       /* NULL value -> null */
void bl_w_strn(bl_w_t *w, const char *key, const char *value, size_t n);
void bl_w_int(bl_w_t *w, const char *key, int64_t value);
void bl_w_bool(bl_w_t *w, const char *key, bool value);
void bl_w_null(bl_w_t *w, const char *key);
void bl_w_dec1(bl_w_t *w, const char *key, int32_t tenths);          /* 14 -> 1.4 */
void bl_w_point(bl_w_t *w, const char *key, int32_t lat_e6, int32_t lon_e6);  /* [lat,lon] */
void bl_w_u16s(bl_w_t *w, const char *key, const uint16_t *v, int n);
void bl_w_i16s(bl_w_t *w, const char *key, const int16_t *v, int n);
void bl_w_raw(bl_w_t *w, const char *key, const char *json);        /* already JSON */

/* Low level: append text as it is / a coordinate (millionths) as 6 decimals. */
void bl_w_text(bl_w_t *w, const char *s);
void bl_w_e6(bl_w_t *w, int32_t e6);

/* Close the line with "}". Returns the line ('\0'-terminated, no newline), or NULL if it
   did not fit. */
const char *bl_w_end(bl_w_t *w);

#ifdef __cplusplus
}
#endif

#endif /* BL_JSON_H */
