/*
 * bl_settings.h - boat settings the app may change (PROTOCOL.md 5.4: b_set, b_cfg).
 * The boat code declares them; BoatLink checks, keeps (until restart) and reports them.
 */
#ifndef BL_SETTINGS_H
#define BL_SETTINGS_H

#include <stdbool.h>
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

/* After the app's hello: b_cfg (only when there are settings). */
void bl_settings_hello(void);

/* The b_set command: NULL when accepted (b_cfg follows), else the refusal. */
const char *bl_settings_command(const char *line, size_t n);

/* From every loop: b_cfg after the boat code added a setting while an app is connected. */
void bl_settings_update(void);

#ifdef __cplusplus
}
#endif

#endif /* BL_SETTINGS_H */
