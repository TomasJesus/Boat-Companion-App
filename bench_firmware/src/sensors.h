/*
 * sensors.h - the boat's other sensors on the bench: read and printed to prove the wiring
 * works. The demo's position and heading are simulated (demo_nav), not taken from these.
 *
 *   turbidity  A7 (analog, through the signal board)
 *   compass    QMC5883P on I2C (A4 / A5, address 0x2C)
 *   IMU        BMI160 on I2C (address 0x68 or 0x69)
 *   GPS        NMEA on D0 (from the GPS's TX) / D1 (to its RX), FIX pin on D6. Used only for
 *              the time, when it has a fix (indoors it usually has none).
 */
#ifndef SENSORS_H
#define SENSORS_H

#include <stdbool.h>
#include <stdint.h>

#define PIN_TURBIDITY  A7
#define PIN_GPS_FIX    D6
#define GPS_BAUD       9600

typedef struct {
    int turb_raw;           /* 0..4095 */
    int turb_mv;            /* millivolts at the pin */
    bool compass_found;
    int16_t mag[3];         /* raw X, Y, Z */
    bool imu_found;
    int16_t acc[3];         /* raw, +-2 g range: 16384 = 1 g */
    int16_t gyr[3];         /* raw, +-2000 deg/s range: 16.4 = 1 deg/s */
    uint32_t gps_lines;     /* NMEA sentences received */
    bool gps_fix;           /* the last RMC sentence said "A" (valid) */
    bool gps_fix_pin;       /* level of the FIX pin now */
    uint64_t gps_utc_ms;    /* time of the last valid RMC (0: none yet) */
    uint32_t gps_utc_at;    /* millis() when it arrived */
} sensors_t;

void sensors_begin(void);   /* after boatlink_begin() (it starts I2C for the AS7341) */
void sensors_update(void);  /* every loop: reads the GPS characters; the rest about once a second */
const sensors_t *sensors(void);

/* Turbidity now (fresh reading), for the note to the app. */
void sensors_read_turbidity(int *raw, int *mv);

/* True once for every new valid GPS time; *utc_ms is that time, corrected to now. */
bool sensors_take_gps_time(uint64_t *utc_ms);

#endif /* SENSORS_H */
