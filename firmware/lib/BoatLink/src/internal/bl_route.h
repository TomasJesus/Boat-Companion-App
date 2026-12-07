/*
 * bl_route.h - the route (PROTOCOL.md 8): upload in pieces, checks, kept in flash.
 * A route is never half stored: only a checked route replaces the stored one.
 */
#ifndef BL_ROUTE_H
#define BL_ROUTE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "../BoatLink.h"

#ifdef __cplusplus
extern "C" {
#endif

#define BL_ROUTE_PIECE   160   /* bytes of route text per route_chunk */
#define BL_ROUTE_ID_MAX  16    /* characters */
#define BL_ROUTE_FILE    "/boatlink_route.txt"   /* in flash: id, "\n", route text */

/* Load the stored route from flash (start-up). */
void bl_route_load(void);

/* The commands. Each returns NULL when accepted or the refusal ("bad", "too_big", ...).
   The caller has already refused them while armed. */
const char *bl_route_cmd_begin(const char *id, int64_t n, int64_t len, const char *crc_hex);
const char *bl_route_cmd_chunk(int64_t i, const char *d, size_t d_len);
const char *bl_route_cmd_end(void);

/* Drop an upload in progress (a new session, a disconnect). The stored route stays. */
void bl_route_cancel_upload(void);

/* The stored route, NULL if none. */
const boatlink_route_t *bl_route_get(void);

/* The point is inside the stored route's geofence (false without a route). */
bool bl_route_inside(int32_t lat_e6, int32_t lon_e6);

/* Plain checks, also used by the tests: parse route text into *out (points malloc'ed,
   free with bl_route_free). NULL on success, else why. */
const char *bl_route_parse(const char *text, size_t len, boatlink_route_t *out);
void bl_route_free(boatlink_route_t *r);
bool bl_point_in_polygon(int32_t lat_e6, int32_t lon_e6, const boatlink_point_t *poly, int n);

#ifdef __cplusplus
}
#endif

#endif /* BL_ROUTE_H */
