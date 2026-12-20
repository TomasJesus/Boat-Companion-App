/*
 * bl_hw_arduino.cpp - bl_hw.h for the ESP32 (Arduino core 3.3+ / 4.x): Bluetooth LE through
 * the core's BLEStream (Nordic UART Service), the SD library on its own SPI pins, LittleFS.
 *
 * The only BoatLink file that calls Arduino or ESP-IDF. Settings come from ../BoatLink.h.
 * Not compiled on the PC (the unit tests use a fake).
 */
#if defined(ARDUINO)

#if !defined(ESP32)
#error "BoatLink needs an ESP32 with Bluetooth LE (e.g. ESP32-S3)"
#endif

#include <Arduino.h>
#include <BLE.h>
#include <FS.h>
#include <LittleFS.h>
#include <SD.h>
#include <SPI.h>
#include <esp_random.h>
#include <esp_timer.h>

#include "../BoatLink.h"
#include "bl_core.h"
#include "bl_hw.h"

/* ------------------------------------------------------------------ general */

uint64_t bl_hw_uptime_ms(void)
{
    return (uint64_t)(esp_timer_get_time() / 1000);   /* the clock millis() uses, in 64 bits */
}

uint32_t bl_hw_random32(void)
{
    return esp_random();   /* hardware random (true random while the radio is on) */
}

void bl_hw_debug(const char *text)
{
    Serial.println(text);
}

/* ------------------------------------------------------------------ Bluetooth LE */

#define NO_APP 0xFFFF
#define RX_SIZE 4096

static BLEStream ble;                          /* NUS service + advertising, from the core */
static volatile uint16_t app_handle = NO_APP;  /* the connection we talk to */
static volatile uint32_t generation = 0;
static volatile bool kick_others = false;      /* a second app connected: drop it */
static uint64_t next_adv_check_ms = 0;

/* Our own receive ring: only bytes from the app we talk to (BLEStream merges all peers). */
static char rx[RX_SIZE];
static volatile size_t rx_head = 0, rx_used = 0;
static portMUX_TYPE rx_lock = portMUX_INITIALIZER_UNLOCKED;

/* The callbacks run in the Bluetooth task: keep them short, no BLE calls from here. */
static void on_connect(const BLEConnInfo &conn)
{
    if (app_handle == NO_APP) {
        app_handle = conn.getHandle();
        portENTER_CRITICAL(&rx_lock);
        rx_head = 0;
        rx_used = 0;
        portEXIT_CRITICAL(&rx_lock);
        generation = generation + 1;
    } else {
        kick_others = true;   /* one app at a time (PROTOCOL.md 2) */
    }
}

static void on_disconnect(const BLEConnInfo &conn, uint8_t reason)
{
    (void)reason;
    if (conn.getHandle() == app_handle) {
        app_handle = NO_APP;
        generation = generation + 1;
        kick_others = true;   /* anyone else still connected was never ours */
    }
}

static void on_data(const BLEConnInfo &conn, const uint8_t *data, size_t len)
{
    if (conn.getHandle() != app_handle) return;   /* not from our app: ignored */
    portENTER_CRITICAL(&rx_lock);
    for (size_t k = 0; k < len && rx_used < RX_SIZE; k++) {
        rx[(rx_head + rx_used) % RX_SIZE] = (char)data[k];
        rx_used = rx_used + 1;
    }
    portEXIT_CRITICAL(&rx_lock);
    bl_core_rx_sniff(data, len);   /* after the bytes are readable: see boatlink_update() */
}

bool bl_hw_link_begin(const char *name)
{
    ble.onConnect(on_connect);
    ble.onDisconnect(on_disconnect);
    ble.onPeerData(on_data);
    BTStatus status = ble.begin(name);   /* starts BLE, the NUS service and advertising */
    if (!status) {
        Serial.printf("BoatLink: Bluetooth start failed: %s\n", status.toString());
        return false;
    }
    return true;
}

bool bl_hw_link_connected(void)
{
    return app_handle != NO_APP;
}

uint32_t bl_hw_link_generation(void)
{
    return generation;
}

size_t bl_hw_link_read(char *buf, size_t max)
{
    size_t n = 0;
    portENTER_CRITICAL(&rx_lock);
    while (n < max && rx_used > 0) {
        buf[n++] = rx[rx_head];
        rx_head = (rx_head + 1) % RX_SIZE;
        rx_used = rx_used - 1;
    }
    portEXIT_CRITICAL(&rx_lock);
    return n;
}

size_t bl_hw_link_write(const char *data, size_t len)
{
    uint16_t handle = app_handle;
    if (handle == NO_APP) return len;   /* nobody to send to: dropped */
    /* writeTo, not write: write() counts a notification the stack had no buffer for as sent
     * (lost bytes). writeTo stops there, so the rest stays queued for the next loop. */
    for (const BLEConnInfo &peer : ble.peers()) {
        if (peer.getHandle() == handle) return ble.writeTo(peer, (const uint8_t *)data, len);
    }
    return 0;   /* not in the list yet: try again next loop */
}

void bl_hw_link_service(void)
{
    if (kick_others) {
        kick_others = false;
        BLEServer server = BLE.createServer();   /* the one server BLEStream uses */
        for (const BLEConnInfo &peer : ble.peers()) {
            if (peer.getHandle() != app_handle) server.disconnect(peer.getHandle());
        }
    }
    /* No advertising while our app is connected (it restarts after a dropped extra). */
    uint64_t now = bl_hw_uptime_ms();
    if (app_handle != NO_APP && now >= next_adv_check_ms) {
        next_adv_check_ms = now + 500;
        BLEAdvertising adv = BLE.getAdvertising();
        if (adv && adv.isAdvertising()) adv.stop();
    }
}

/* ------------------------------------------------------------------ flash (LittleFS) */

static bool flash_ready(void)
{
    static bool ok = false;
    /* Already mounted by BacteriaSensor (same partition): just true. A new partition is
       formatted once on the first start (a few seconds). */
    if (!ok) ok = LittleFS.begin(true, "/littlefs", 10, BOATLINK_FS_PARTITION);
    return ok;
}

long bl_hw_flash_size(const char *path)
{
    if (!flash_ready() || !LittleFS.exists(path)) return -1;
    File f = LittleFS.open(path, "r");
    if (!f) return -1;
    long size = (long)f.size();
    f.close();
    return size;
}

bool bl_hw_flash_read(const char *path, char *buf, size_t cap)
{
    if (!flash_ready()) return false;
    File f = LittleFS.open(path, "r");
    if (!f) return false;
    size_t size = f.size();
    bool ok = size <= cap && f.read((uint8_t *)buf, size) == size;
    f.close();
    return ok;
}

bool bl_hw_flash_write(const char *path, const char *data, size_t len)
{
    char tmp[64];
    if (!flash_ready()) return false;
    snprintf(tmp, sizeof(tmp), "%s.tmp", path);
    File f = LittleFS.open(tmp, "w");
    if (!f) return false;
    bool ok = f.write((const uint8_t *)data, len) == len;
    f.close();
    /* rename replaces the old file in one step: a power cut leaves the old or the new one */
    return ok && LittleFS.rename(tmp, path);
}

/* ------------------------------------------------------------------ SD card */

static SPIClass sd_spi(FSPI);   /* SPI2 on the pins from BoatLink.h, not the board's default */
static bool sd_spi_started = false;
static bool sd_mounted = false;
static File append_file;
static File read_files[2];

void bl_hw_sd_end(void)
{
    if (append_file) append_file.close();
    for (int k = 0; k < 2; k++) {
        if (read_files[k]) read_files[k].close();
    }
    if (sd_mounted) SD.end();
    sd_mounted = false;
}

bool bl_hw_sd_begin(void)
{
    bl_hw_sd_end();
    if (!sd_spi_started) {
        sd_spi.begin(BOATLINK_SD_SCK, BOATLINK_SD_MISO, BOATLINK_SD_MOSI, BOATLINK_SD_CS);
        sd_spi_started = true;
    }
    /* mount point "/sd", up to 8 open files, never format the card */
    if (!SD.begin(BOATLINK_SD_CS, sd_spi, BOATLINK_SD_FREQ_HZ, "/sd", 8, false)) return false;
    sd_mounted = true;
    if (SD.cardType() == CARD_NONE) {
        bl_hw_sd_end();
        return false;
    }
    return true;
}

bool bl_hw_sd_check(void)
{
    static uint8_t sector[512];
    return sd_mounted && SD.readRAW(sector, 0);   /* a removed card does not answer */
}

bool bl_hw_sd_mkdir(const char *path)
{
    return sd_mounted && (SD.exists(path) || SD.mkdir(path));
}

bool bl_hw_sd_exists(const char *path)
{
    return sd_mounted && SD.exists(path);
}

bool bl_hw_sd_append_open(const char *path)
{
    if (!sd_mounted) return false;
    if (append_file) append_file.close();
    append_file = SD.open(path, FILE_APPEND);
    return (bool)append_file;
}

bool bl_hw_sd_append(const char *data, size_t len)
{
    return append_file && append_file.write((const uint8_t *)data, len) == len;
}

bool bl_hw_sd_append_flush(void)
{
    if (!append_file) return false;
    append_file.flush();   /* no error result: a lost card shows up in bl_hw_sd_check() */
    return true;
}

void bl_hw_sd_append_close(void)
{
    if (append_file) append_file.close();
}

bool bl_hw_sd_append_line(const char *path, const char *line)
{
    if (!sd_mounted) return false;
    File f = SD.open(path, FILE_APPEND);
    if (!f) return false;
    size_t n = strlen(line);
    bool ok = f.write((const uint8_t *)line, n) == n && f.write((uint8_t)'\n') == 1;
    f.close();
    return ok;
}

bool bl_hw_sd_read_open(int slot, const char *path, long *size)
{
    if (!sd_mounted || slot < 0 || slot > 1) return false;
    if (read_files[slot]) read_files[slot].close();
    read_files[slot] = SD.open(path, FILE_READ);
    if (!read_files[slot]) return false;
    if (read_files[slot].isDirectory()) {
        read_files[slot].close();
        return false;
    }
    *size = (long)read_files[slot].size();
    return true;
}

long bl_hw_sd_read(int slot, char *buf, size_t max)
{
    if (slot < 0 || slot > 1 || !read_files[slot]) return -1;
    return (long)read_files[slot].read((uint8_t *)buf, max);
}

void bl_hw_sd_read_close(int slot)
{
    if (slot >= 0 && slot <= 1 && read_files[slot]) read_files[slot].close();
}

bool bl_hw_sd_list(const char *dir, bl_hw_list_cb cb, void *ctx)
{
    if (!sd_mounted) return false;
    File d = SD.open(dir);
    if (!d || !d.isDirectory()) return false;
    for (File f = d.openNextFile(); f; f = d.openNextFile()) {
        if (!f.isDirectory()) cb(f.name(), (long)f.size(), ctx);   /* name() has no folder */
        f.close();
    }
    d.close();
    return true;
}

#endif /* ARDUINO */
