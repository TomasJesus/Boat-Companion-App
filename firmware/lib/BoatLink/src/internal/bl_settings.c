/*
 * bl_settings.c - boat settings the app may change (PROTOCOL.md 5.4).
 * Plain C, no board calls.
 */
#include "bl_settings.h"

#include <string.h>

#include "../BoatLink.h"
#include "bl_core.h"
#include "bl_hw.h"
#include "bl_json.h"

typedef struct {
    char name[BOATLINK_SETTING_NAME + 1];
    int32_t min, max, value;
} setting_t;

static setting_t settings[BOATLINK_SETTINGS_MAX];
static int n_settings = 0;
static bool cfg_due = false;   /* send b_cfg at the next update (a setting was added) */

static setting_t *find(const char *name)
{
    for (int k = 0; k < n_settings; k++) {
        if (strcmp(settings[k].name, name) == 0) return &settings[k];
    }
    return NULL;
}

/* 1-12 characters a-z, 0-9, _ ; not a protocol field of every command. */
static bool good_name(const char *name)
{
    size_t n = name ? strlen(name) : 0;
    if (n < 1 || n > BOATLINK_SETTING_NAME) return false;
    if (strcmp(name, "t") == 0 || strcmp(name, "id") == 0) return false;
    return strspn(name, "abcdefghijklmnopqrstuvwxyz0123456789_") == n;
}

/* One of the objects of b_cfg: which = 0 value, 1 min, 2 max. */
static void write_object(bl_w_t *w, const char *key, int which)
{
    char buf[BL_LINE_BUF];
    bl_w_t o;
    bl_w_begin(&o, buf, sizeof(buf), NULL);
    for (int k = 0; k < n_settings; k++) {
        const setting_t *s = &settings[k];
        bl_w_int(&o, s->name, which == 0 ? s->value : which == 1 ? s->min : s->max);
    }
    if (bl_w_end(&o)) bl_w_raw(w, key, buf);
    else w->ok = false;
}

static void send_cfg(void)
{
    char buf[BL_LINE_BUF];
    bl_w_t w;
    if (n_settings == 0) return;
    bl_w_begin(&w, buf, sizeof(buf), "b_cfg");
    write_object(&w, "set", 0);
    write_object(&w, "min", 1);
    write_object(&w, "max", 2);
    if (bl_w_end(&w)) bl_send(buf);
    else bl_hw_debug("BoatLink: b_cfg too long (fewer or shorter settings)");
}

void bl_settings_hello(void)
{
    cfg_due = false;
    send_cfg();
}

const char *bl_settings_command(const char *line, size_t n)
{
    int64_t want[BOATLINK_SETTINGS_MAX];
    bool given[BOATLINK_SETTINGS_MAX];
    int found = 0;

    /* Check every value first: one bad value refuses the whole command. */
    for (int k = 0; k < n_settings; k++) {
        bl_jval_t v;
        given[k] = bl_json_get(line, n, settings[k].name, &v);
        if (!given[k]) continue;
        if (!bl_jval_int(&v, &want[k]) || want[k] < settings[k].min || want[k] > settings[k].max) return "bad";
        found++;
    }
    if (found == 0) return "bad";
    for (int k = 0; k < n_settings; k++) {
        if (given[k]) settings[k].value = (int32_t)want[k];
    }
    send_cfg();   /* held until the ack has gone */
    return NULL;
}

void bl_settings_update(void)
{
    if (cfg_due && bl_hw_link_connected()) {
        cfg_due = false;
        send_cfg();
    }
}

/* ------------------------------------------------------------------ the boat code's API */

bool boatlink_add_setting(const char *name, int32_t min, int32_t max, int32_t value)
{
    setting_t *s;
    if (!good_name(name) || min > max || value < min || value > max) return false;
    s = find(name);
    if (!s) {
        if (n_settings >= BOATLINK_SETTINGS_MAX) return false;
        s = &settings[n_settings++];
        strcpy(s->name, name);
    }
    s->min = min;
    s->max = max;
    s->value = value;
    cfg_due = true;
    return true;
}

int32_t boatlink_setting(const char *name)
{
    const setting_t *s = find(name);
    return s ? s->value : 0;
}
