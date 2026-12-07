/*
 * bl_hw.h - what BoatLink needs from the board: Bluetooth, time, flash, SD card.
 *
 * PORTABLE interface, like bs_hw.h in BacteriaSensor. The Arduino implementation is
 * bl_hw_arduino.cpp (settings from ../BoatLink.h). The PC unit tests use a fake.
 * Nothing else in this folder touches hardware.
 */
#ifndef BL_HW_H
#define BL_HW_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* ---- general ---- */

uint64_t bl_hw_uptime_ms(void);   /* ms since start-up (same clock as millis()) */
uint32_t bl_hw_random32(void);    /* a random number (hardware random on the ESP32) */
void bl_hw_debug(const char *text);  /* one line to the debug output (Serial) */

/* ---- the Bluetooth link (Nordic UART Service) ---- */

/* Start Bluetooth and advertise `name`. False if it failed. */
bool bl_hw_link_begin(const char *name);

/* An app is connected. */
bool bl_hw_link_connected(void);

/* Goes up by one at every connect and disconnect: a change means a new connection. */
uint32_t bl_hw_link_generation(void);

/* Received bytes: copies up to max into buf, returns how many (0: none). */
size_t bl_hw_link_read(char *buf, size_t max);

/* Send bytes: returns how many were accepted (may be fewer when Bluetooth is busy). */
size_t bl_hw_link_write(const char *data, size_t len);

/* Housekeeping from the loop: keep one app at a time (drop a second one). */
void bl_hw_link_service(void);

/* ---- flash (small files that survive a restart: the route, the run counter) ---- */

/* Size of a file in flash, -1 if there is none. */
long bl_hw_flash_size(const char *path);

/* Read a whole file into buf (cap bytes). False if missing or larger. */
bool bl_hw_flash_read(const char *path, char *buf, size_t cap);

/* Replace a file (written to a temporary file first, so a power cut keeps the old one). */
bool bl_hw_flash_write(const char *path, const char *data, size_t len);

/* ---- SD card ---- */

bool bl_hw_sd_begin(void);    /* mount the card (unmounts first). False: no card / no FAT */
bool bl_hw_sd_check(void);    /* the mounted card still answers */
void bl_hw_sd_end(void);      /* unmount (closes every file) */

bool bl_hw_sd_mkdir(const char *path);   /* true if it exists afterwards */
bool bl_hw_sd_exists(const char *path);

/* The one file being recorded: open for appending, add bytes, flush to the card, close. */
bool bl_hw_sd_append_open(const char *path);
bool bl_hw_sd_append(const char *data, size_t len);
bool bl_hw_sd_append_flush(void);
void bl_hw_sd_append_close(void);

/* Add one line (plus "\n") to another file and close it again (the run index). */
bool bl_hw_sd_append_line(const char *path, const char *line);

/* Reading, in two independent slots (0: a download, 1: scanning at start-up / listing). */
bool bl_hw_sd_read_open(int slot, const char *path, long *size);
long bl_hw_sd_read(int slot, char *buf, size_t max);   /* bytes read, 0 at the end, -1 error */
void bl_hw_sd_read_close(int slot);

/* Every file in a directory: cb(name without the folder, size, ctx). False if no directory. */
typedef void (*bl_hw_list_cb)(const char *name, long size, void *ctx);
bool bl_hw_sd_list(const char *dir, bl_hw_list_cb cb, void *ctx);

#ifdef __cplusplus
}
#endif

#endif /* BL_HW_H */
