/*
 * sensors.cpp - turbidity, compass, IMU and GPS time on the bench. See sensors.h.
 * The compass and IMU are read with a few raw I2C registers (no extra libraries); the values
 * are only printed. Check the registers against the datasheets before relying on them.
 */
#include "sensors.h"

#include <Arduino.h>
#include <Wire.h>
#include <string.h>

#define QMC_ADDR        0x2C   /* QMC5883P */
#define QMC_CHIP_ID     0x80
#define BMI_CHIP_ID     0xD1   /* BMI160 */
#define READ_EVERY_MS   1000

static sensors_t s;
static uint8_t bmi_addr = 0;
static uint32_t next_read_ms = 0;
static char nmea[100];
static size_t nmea_len = 0;
static bool gps_time_new = false;

/* ------------------------------------------------------------------ I2C helpers */

static bool i2c_write(uint8_t addr, uint8_t reg, uint8_t value)
{
    Wire.beginTransmission(addr);
    Wire.write(reg);
    Wire.write(value);
    return Wire.endTransmission() == 0;
}

static bool i2c_read(uint8_t addr, uint8_t reg, uint8_t *buf, size_t n)
{
    Wire.beginTransmission(addr);
    Wire.write(reg);
    if (Wire.endTransmission(false) != 0) return false;
    if (Wire.requestFrom(addr, (uint8_t)n) != n) return false;
    for (size_t i = 0; i < n; i++) buf[i] = Wire.read();
    return true;
}

static int16_t le16(const uint8_t *b) { return (int16_t)(b[0] | (b[1] << 8)); }

/* ------------------------------------------------------------------ compass and IMU */

static void compass_begin(void)
{
    uint8_t id = 0;
    s.compass_found = i2c_read(QMC_ADDR, 0x00, &id, 1) && id == QMC_CHIP_ID;
    if (!s.compass_found) return;
    /* From the QMC5883P datasheet's example: axis signs, set/reset on + 8 G range,
       then normal mode at 200 Hz. */
    i2c_write(QMC_ADDR, 0x29, 0x06);
    i2c_write(QMC_ADDR, 0x0B, 0x08);
    i2c_write(QMC_ADDR, 0x0A, 0xCD);
}

static void imu_begin(void)
{
    const uint8_t addrs[] = { 0x68, 0x69 };   /* SDO low / high */
    for (uint8_t a : addrs) {
        uint8_t id = 0;
        if (i2c_read(a, 0x00, &id, 1) && id == BMI_CHIP_ID) bmi_addr = a;
    }
    s.imu_found = bmi_addr != 0;
    if (!s.imu_found) return;
    i2c_write(bmi_addr, 0x7E, 0x11);   /* accelerometer: normal mode */
    delay(5);
    i2c_write(bmi_addr, 0x7E, 0x15);   /* gyroscope: normal mode (needs ~80 ms) */
    delay(80);
}

static void read_i2c_sensors(void)
{
    uint8_t b[12];
    if (s.compass_found && i2c_read(QMC_ADDR, 0x01, b, 6)) {
        for (int i = 0; i < 3; i++) s.mag[i] = le16(b + 2 * i);
    }
    if (s.imu_found && i2c_read(bmi_addr, 0x0C, b, 12)) {   /* gyro X Y Z, then accel X Y Z */
        for (int i = 0; i < 3; i++) {
            s.gyr[i] = le16(b + 2 * i);
            s.acc[i] = le16(b + 6 + 2 * i);
        }
    }
}

/* ------------------------------------------------------------------ GPS (NMEA RMC) */

/* Days since 1970-01-01 of a date (proleptic Gregorian calendar). */
static int64_t days_from_civil(int y, int m, int d)
{
    y -= m <= 2;
    int era = (y >= 0 ? y : y - 399) / 400;
    int yoe = y - era * 400;
    int doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
    int doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    return (int64_t)era * 146097 + doe - 719468;
}

/* The n-th comma-separated field of a sentence (0 = "$GPRMC"), copied into out. */
static bool field(const char *line, int n, char *out, size_t cap)
{
    const char *p = line;
    for (int i = 0; i < n; i++) {
        p = strchr(p, ',');
        if (!p) return false;
        p++;
    }
    size_t len = strcspn(p, ",*");
    if (len >= cap) return false;
    memcpy(out, p, len);
    out[len] = '\0';
    return true;
}

static bool checksum_ok(const char *line)
{
    const char *star = strchr(line, '*');
    if (line[0] != '$' || !star || strlen(star) < 3) return false;
    uint8_t x = 0;
    for (const char *p = line + 1; p < star; p++) x ^= (uint8_t)*p;
    return x == (uint8_t)strtol(star + 1, NULL, 16);
}

/* $GPRMC / $GNRMC: time, status (A = valid), date. */
static void nmea_line(const char *line)
{
    char t[16], st[4], d[10];
    s.gps_lines++;
    if (!checksum_ok(line) || strncmp(line + 3, "RMC", 3) != 0) return;
    if (!field(line, 1, t, sizeof(t)) || !field(line, 2, st, sizeof(st)) || !field(line, 9, d, sizeof(d))) return;
    s.gps_fix = st[0] == 'A';
    if (!s.gps_fix || strlen(t) < 6 || strlen(d) != 6) return;
    int hh = (t[0] - '0') * 10 + t[1] - '0', mm = (t[2] - '0') * 10 + t[3] - '0', ss = (t[4] - '0') * 10 + t[5] - '0';
    int ms = t[6] == '.' ? (int)(atof(t + 6) * 1000.0 + 0.5) : 0;
    int day = (d[0] - '0') * 10 + d[1] - '0', mon = (d[2] - '0') * 10 + d[3] - '0', yr = 2000 + (d[4] - '0') * 10 + d[5] - '0';
    int64_t days = days_from_civil(yr, mon, day);
    s.gps_utc_ms = (uint64_t)((days * 86400 + hh * 3600 + mm * 60 + ss) * 1000 + ms);
    s.gps_utc_at = millis();
    gps_time_new = true;
}

static void read_gps(void)
{
    while (Serial0.available()) {
        char c = (char)Serial0.read();
        if (c == '\r') continue;
        if (c == '\n') {
            nmea[nmea_len] = '\0';
            if (nmea_len > 6) nmea_line(nmea);
            nmea_len = 0;
        } else if (nmea_len < sizeof(nmea) - 1) {
            nmea[nmea_len++] = c;
        } else {
            nmea_len = 0;   /* too long: not NMEA, start again */
        }
    }
}

/* ------------------------------------------------------------------ public */

void sensors_begin(void)
{
    memset(&s, 0, sizeof(s));
    pinMode(PIN_GPS_FIX, INPUT);
    analogReadResolution(12);
    Serial0.begin(GPS_BAUD);   /* UART0 on D0 (RX) / D1 (TX) */
    compass_begin();
    imu_begin();
}

void sensors_update(void)
{
    read_gps();
    uint32_t now = millis();
    if ((int32_t)(now - next_read_ms) < 0) return;
    next_read_ms = now + READ_EVERY_MS;
    sensors_read_turbidity(&s.turb_raw, &s.turb_mv);
    s.gps_fix_pin = digitalRead(PIN_GPS_FIX) == HIGH;
    read_i2c_sensors();
}

const sensors_t *sensors(void) { return &s; }

void sensors_read_turbidity(int *raw, int *mv)
{
    *raw = analogRead(PIN_TURBIDITY);
    *mv = (int)analogReadMilliVolts(PIN_TURBIDITY);
}

bool sensors_take_gps_time(uint64_t *utc_ms)
{
    if (!gps_time_new) return false;
    gps_time_new = false;
    *utc_ms = s.gps_utc_ms + (uint32_t)(millis() - s.gps_utc_at);
    return true;
}
