/*
 * bl_sensor.h - the bacteria sensor for the app (PROTOCOL.md 9): passes BacteriaSensor's
 * structs on as messages and runs the Sensor-page commands.
 */
#ifndef BL_SENSOR_H
#define BL_SENSOR_H

#include <stdbool.h>
#include <stddef.h>

#include "BacteriaSensor.h"

#ifdef __cplusplus
extern "C" {
#endif

void bl_sensor_begin(void);     /* bacteria_begin() */
void bl_sensor_update(void);    /* bacteria_update() and the messages */

/* After the app's hello: sensor and cal. */
void bl_sensor_hello(void);

/* A sensor command (s_...): NULL when accepted, else the refusal. The caller has already
   refused it while armed. line / n: the whole command (for its fields). */
const char *bl_sensor_command(const char *t, const char *line, size_t n);

void bl_sensor_estop(void);          /* stop a test / calibration at once */
void bl_sensor_session_end(void);    /* stop sending the calibration points */

/* The boat code's own samples (boatlink_take_sample / boatlink_sample_done). */
bool bl_sensor_take_sample(void);
bool bl_sensor_sample_done(bacteria_result_t *result);

/* "cyano" / "algae" / "clear" / "uncertain" / "none" (PROTOCOL.md 9). */
const char *bl_says(bacteria_answer_t answer, bool other_algae, bool is_sample);

#ifdef __cplusplus
}
#endif

#endif /* BL_SENSOR_H */
