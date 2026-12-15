/*
 * motors.cpp - L298N, two motors, PWM on the IN pins (ESP32 LEDC). See motors.h.
 */
#include "motors.h"

#include <Arduino.h>
#include <stdio.h>

#define PWM_HZ    1000
#define PWM_BITS  8
#define PWM_MAX   255

static char state[24] = "off";

static void out(int pin, int pct)
{
    if (pct < 0) pct = 0;
    if (pct > 100) pct = 100;
    ledcWrite(pin, (uint32_t)(pct * PWM_MAX / 100));   /* core 3+: ledcWrite by pin */
}

/* One motor: pct > 0 forward, < 0 backwards, 0 off (both inputs low: coasts). */
static void motor(int fwd_pin, int rev_pin, int pct)
{
    out(fwd_pin, pct > 0 ? pct : 0);
    out(rev_pin, pct < 0 ? -pct : 0);
}

void motors_begin(void)
{
    const int pins[] = { PIN_LEFT_FWD, PIN_LEFT_REV, PIN_RIGHT_FWD, PIN_RIGHT_REV };
    for (int pin : pins) {
        digitalWrite(pin, LOW);
        pinMode(pin, OUTPUT);
        ledcAttach(pin, PWM_HZ, PWM_BITS);   /* a free LEDC channel per pin */
        ledcWrite(pin, 0);
    }
    motors_off();
}

void motors_off(void)
{
    motor(PIN_LEFT_FWD, PIN_LEFT_REV, 0);
    motor(PIN_RIGHT_FWD, PIN_RIGHT_REV, 0);
    snprintf(state, sizeof(state), "off");
}

void motors_forward(int pct)
{
    motor(PIN_LEFT_FWD, PIN_LEFT_REV, pct);
    motor(PIN_RIGHT_FWD, PIN_RIGHT_REV, pct);
    snprintf(state, sizeof(state), "forward %d%%", pct);
}

void motors_turn(int dir, int pct)
{
    /* Turning right: left forward, right backwards (and the other way round). */
    motor(PIN_LEFT_FWD, PIN_LEFT_REV, dir > 0 ? pct : -pct);
    motor(PIN_RIGHT_FWD, PIN_RIGHT_REV, dir > 0 ? -pct : pct);
    snprintf(state, sizeof(state), "turn %s %d%%", dir > 0 ? "right" : "left", pct);
}

const char *motors_state(void) { return state; }
