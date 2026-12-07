/*
 * fake_hw.h - fake board for the PC tests: an in-memory Bluetooth link, SD card, flash and
 * clock (bl_hw.h), and a bacteria sensor that is not connected (bs_hw.h).
 */
#ifndef FAKE_HW_H
#define FAKE_HW_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

extern uint64_t fake_ms;          /* the board clock: tests move it on */
extern bool fake_card_in;         /* an SD card is in the slot */
extern size_t fake_write_max;     /* Bluetooth takes at most this many bytes per call */

void fake_connect(void);
void fake_disconnect(void);

/* The app sends one line (the "\n" is added). */
void fake_app_line(const char *line);
void fake_app_bytes(const char *data, size_t len);

/* Everything the boat sent since the last call ('\0'-terminated; valid until the next call). */
const char *fake_take_output(void);

/* Files on the fake SD card / in the fake flash. */
const char *fake_sd_file(const char *path, size_t *len);   /* NULL if missing */
void fake_sd_put(const char *path, const char *data);
const char *fake_flash_file(const char *path);

#endif /* FAKE_HW_H */
