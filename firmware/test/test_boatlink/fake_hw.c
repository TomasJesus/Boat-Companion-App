/*
 * fake_hw.c - the fake board for the PC tests (see fake_hw.h).
 */
#include "fake_hw.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "internal/bl_hw.h"
#include "internal/bs_hw.h"

uint64_t fake_ms = 1000;
bool fake_card_in = true;
size_t fake_write_max = 100000;

/* ------------------------------------------------------------------ general */

uint64_t bl_hw_uptime_ms(void) { return fake_ms; }

uint32_t bl_hw_random32(void)
{
    static uint32_t x = 12345;
    x = x * 1103515245u + 12345u;
    return x;
}

void bl_hw_debug(const char *text) { (void)text; }

/* ------------------------------------------------------------------ link */

static bool connected = false;
static uint32_t generation = 0;
static char rx[8192];
static size_t rx_len = 0, rx_pos = 0;
static char tx[262144];
static size_t tx_len = 0;

void fake_connect(void) { connected = true; generation++; }
void fake_disconnect(void) { connected = false; generation++; }

void fake_app_bytes(const char *data, size_t len)
{
    if (rx_pos == rx_len) rx_pos = rx_len = 0;
    memcpy(rx + rx_len, data, len);
    rx_len += len;
}

void fake_app_line(const char *line)
{
    fake_app_bytes(line, strlen(line));
    fake_app_bytes("\n", 1);
}

const char *fake_take_output(void)
{
    static char out[sizeof(tx) + 1];
    memcpy(out, tx, tx_len);
    out[tx_len] = '\0';
    tx_len = 0;
    return out;
}

bool bl_hw_link_begin(const char *name) { (void)name; return true; }
bool bl_hw_link_connected(void) { return connected; }
uint32_t bl_hw_link_generation(void) { return generation; }
void bl_hw_link_service(void) {}

size_t bl_hw_link_read(char *buf, size_t max)
{
    size_t n = rx_len - rx_pos;
    if (n > max) n = max;
    memcpy(buf, rx + rx_pos, n);
    rx_pos += n;
    return n;
}

size_t bl_hw_link_write(const char *data, size_t len)
{
    if (!connected) return len;
    if (len > fake_write_max) len = fake_write_max;
    if (tx_len + len > sizeof(tx)) len = sizeof(tx) - tx_len;
    memcpy(tx + tx_len, data, len);
    tx_len += len;
    return len;
}

/* ------------------------------------------------------------------ files */

typedef struct {
    char path[64];
    char *data;
    size_t len;
    bool used;
} file_t;

#define MAX_FILES 64
static file_t flash[MAX_FILES], sd[MAX_FILES];

static file_t *find(file_t *fs, const char *path)
{
    for (int i = 0; i < MAX_FILES; i++) {
        if (fs[i].used && strcmp(fs[i].path, path) == 0) return &fs[i];
    }
    return NULL;
}

static file_t *create(file_t *fs, const char *path)
{
    file_t *f = find(fs, path);
    if (f) return f;
    for (int i = 0; i < MAX_FILES; i++) {
        if (!fs[i].used) {
            memset(&fs[i], 0, sizeof(fs[i]));
            fs[i].used = true;
            snprintf(fs[i].path, sizeof(fs[i].path), "%s", path);
            return &fs[i];
        }
    }
    return NULL;
}

static void add(file_t *f, const char *data, size_t len)
{
    f->data = (char *)realloc(f->data, f->len + len + 1);
    memcpy(f->data + f->len, data, len);
    f->len += len;
    f->data[f->len] = '\0';
}

long bl_hw_flash_size(const char *path)
{
    file_t *f = find(flash, path);
    return f ? (long)f->len : -1;
}

bool bl_hw_flash_read(const char *path, char *buf, size_t cap)
{
    file_t *f = find(flash, path);
    if (!f || f->len > cap) return false;
    memcpy(buf, f->data, f->len);
    return true;
}

bool bl_hw_flash_write(const char *path, const char *data, size_t len)
{
    file_t *f = create(flash, path);
    f->len = 0;
    add(f, data, len);
    return true;
}

const char *fake_flash_file(const char *path)
{
    file_t *f = find(flash, path);
    return f ? f->data : NULL;
}

/* ---- SD ---- */

static bool mounted = false;
static file_t *append_file = NULL;
static struct { file_t *f; size_t pos; } reading[2];

bool bl_hw_sd_begin(void) { mounted = fake_card_in; return mounted; }
bool bl_hw_sd_check(void) { return mounted && fake_card_in; }
void bl_hw_sd_end(void) { mounted = false; append_file = NULL; reading[0].f = reading[1].f = NULL; }

bool bl_hw_sd_mkdir(const char *path) { (void)path; return mounted; }
bool bl_hw_sd_exists(const char *path) { return mounted && find(sd, path) != NULL; }

bool bl_hw_sd_append_open(const char *path)
{
    if (!mounted || !fake_card_in) return false;
    append_file = create(sd, path);
    return append_file != NULL;
}

bool bl_hw_sd_append(const char *data, size_t len)
{
    if (!append_file || !fake_card_in) return false;
    add(append_file, data, len);
    return true;
}

bool bl_hw_sd_append_flush(void) { return append_file && fake_card_in; }
void bl_hw_sd_append_close(void) { append_file = NULL; }

bool bl_hw_sd_append_line(const char *path, const char *line)
{
    file_t *f;
    if (!mounted || !fake_card_in || !(f = create(sd, path))) return false;
    add(f, line, strlen(line));
    add(f, "\n", 1);
    return true;
}

bool bl_hw_sd_read_open(int slot, const char *path, long *size)
{
    file_t *f = mounted ? find(sd, path) : NULL;
    if (!f) return false;
    reading[slot].f = f;
    reading[slot].pos = 0;
    *size = (long)f->len;
    return true;
}

long bl_hw_sd_read(int slot, char *buf, size_t max)
{
    file_t *f = reading[slot].f;
    size_t n;
    if (!f) return -1;
    n = f->len - reading[slot].pos;
    if (n > max) n = max;
    memcpy(buf, f->data + reading[slot].pos, n);
    reading[slot].pos += n;
    return (long)n;
}

void bl_hw_sd_read_close(int slot) { reading[slot].f = NULL; }

bool bl_hw_sd_list(const char *dir, bl_hw_list_cb cb, void *ctx)
{
    size_t n = strlen(dir);
    if (!mounted) return false;
    for (int i = 0; i < MAX_FILES; i++) {
        if (sd[i].used && strncmp(sd[i].path, dir, n) == 0 && sd[i].path[n] == '/') {
            cb(sd[i].path + n + 1, (long)sd[i].len, ctx);
        }
    }
    return true;
}

const char *fake_sd_file(const char *path, size_t *len)
{
    file_t *f = find(sd, path);
    if (!f) return NULL;
    if (len) *len = f->len;
    return f->data ? f->data : "";
}

void fake_sd_put(const char *path, const char *data)
{
    file_t *f = create(sd, path);
    f->len = 0;
    add(f, data, strlen(data));
}

/* ------------------------------------------------------------------ bacteria sensor: not connected */

void bs_hw_begin(void) {}
void bs_hw_yield(void) {}
void bs_hw_led_write(bs_led_t led, uint8_t duty_pct) { (void)led; (void)duty_pct; }
bool bs_hw_sensor_init(uint8_t atime, uint16_t astep, uint8_t gain_index)
{
    (void)atime; (void)astep; (void)gain_index;
    return false;
}
bool bs_hw_sensor_set_gain(uint8_t gain_index) { (void)gain_index; return false; }
bool bs_hw_sensor_start(void) { return false; }
int bs_hw_sensor_poll(uint16_t ch[BS_NUM_CH]) { (void)ch; return -1; }
uint32_t bs_hw_millis(void) { return (uint32_t)fake_ms; }
bool bs_hw_i2c_probe(uint8_t addr) { (void)addr; return false; }
const char *bs_hw_board_name(void) { return "test"; }
bool bs_hw_store_load(void *data, uint16_t len) { (void)data; (void)len; return false; }
bool bs_hw_store_save(const void *data, uint16_t len) { (void)data; (void)len; return false; }
