/*
 * bl_runs.h - runs on the SD card (PROTOCOL.md 10): the run file, the index, the runs list,
 * downloads. The card holds the only complete record of a run.
 */
#ifndef BL_RUNS_H
#define BL_RUNS_H

#include <stdbool.h>
#include <stdint.h>

#include "../BoatLink.h"

#ifdef __cplusplus
extern "C" {
#endif

#define BL_RUN_PIECE      300   /* bytes of a run file per run_chunk */
#define BL_RUNS_LISTED    12
#define BL_RUNS_PER_MSG   4
#define BL_RUN_POINTS     20    /* waypoints / corners per run_wp / run_fence line */
#define BL_RUN_ID_MAX     20
#define BL_RUNS_DIR       "/runs"
#define BL_RUNS_INDEX     "/runs/index.jsonl"
#define BL_RUN_COUNTER    "/boatlink_runs.txt"   /* in flash: the last b-number */

/* Mount the card and add unfinished runs to the index (start-up). */
void bl_runs_begin(void);

/* From every loop: card checks and retries, flushing, the download going out. */
void bl_runs_update(void);

bool bl_runs_sd_ok(void);

/* A new run file for this route (header, waypoints, fence). False if the card failed. */
bool bl_runs_start(const boatlink_route_t *route);

bool bl_runs_recording(void);
const char *bl_runs_current_id(void);   /* "" when not recording */

/* One line into the run file (no "\n"). */
void bl_runs_record(const char *line);

/* Close the run: run_close with why, then its index line. */
void bl_runs_close(const char *why);

/* Commands: send the runs list / start a download (NULL or the refusal) / stop it. */
void bl_runs_list(void);
const char *bl_runs_get(const char *id, int64_t from);
void bl_runs_stop_download(void);

/* The run id for a start at utc_ms (clock known) or from the counter: "r261206_142310". */
void bl_run_id_from_utc(uint64_t utc_ms, char out[16]);

#ifdef __cplusplus
}
#endif

#endif /* BL_RUNS_H */
