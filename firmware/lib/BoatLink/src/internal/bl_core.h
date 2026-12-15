/*
 * bl_core.h - what the parts of BoatLink share (BoatLink.c is the core).
 *
 *   BoatLink.c    lines in / out, the session and the key, commands, modes, telemetry, time
 *   bl_route.c    route upload, checks, storage in flash, the geofence
 *   bl_runs.c     the SD card: run files, the index, the runs list, downloads
 *   bl_sensor.c   the bacteria sensor (BacteriaSensor) for the app
 *   bl_settings.c boat settings the app may change (b_set, b_cfg)
 *   bl_json.c     reading / writing JSON lines;  bl_crypto.c  CRC-32 and HMAC
 */
#ifndef BL_CORE_H
#define BL_CORE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "../BoatLink.h"

#ifdef __cplusplus
extern "C" {
#endif

#define BL_IN_LINE    256   /* longest line from the app, with the "\n" (PROTOCOL.md 3) */
#define BL_OUT_LINE   768   /* longest line to the app, with the "\n" */
#define BL_LINE_BUF   BL_OUT_LINE   /* a buffer for one outgoing line (767 characters + '\0') */

/* ---- sending (BoatLink.c) ---- */

/* One line to the app (no "\n"). While a command is being answered it waits until the ack
   has gone. Dropped when no app is connected. */
void bl_send(const char *line);

/* bl_send() and, during a run, also into the run file (event, srun, sample, tel). */
void bl_send_rec(const char *line);

/* An app is connected and the output queue has room for n more bytes (for long jobs). */
bool bl_out_room(size_t n);

/* ---- state (BoatLink.c) ---- */

uint64_t bl_now_ms(void);                 /* protocol time (PROTOCOL.md 3.1) */
uint64_t bl_ms_from_board(uint32_t board_ms);   /* a millis() time to protocol time */
const char *bl_clock_name(void);          /* "gps", "app" or "boot" */
bool bl_clock_known(void);                /* the clock is UTC (gps or app) */
uint16_t bl_boot_id(void);

/* Last position: false before the first one. fix: a current GPS fix. */
bool bl_position(int32_t *lat_e6, int32_t *lon_e6, bool *fix);

bool bl_is_armed(void);
bool bl_on_mission(void);
void bl_sample_counted(void);             /* a sample was sent: tel.smp + 1 */

/* An event to the app and the run log. what = PROTOCOL.md 6.2; text may be NULL. */
void bl_event(const char *what, const char *text);

/* The tel line as it is now (for the run file). */
const char *bl_tel_line(char *buf, size_t cap);

/* ---- E-stop from the Bluetooth receive handler (bl_hw_arduino.cpp) ---- */

/* Called with every received packet, in the Bluetooth task: notices "estop" at once so
   boatlink_may_drive() is false before the next loop(). */
void bl_core_rx_sniff(const uint8_t *data, size_t len);

#ifdef __cplusplus
}
#endif

#endif /* BL_CORE_H */
