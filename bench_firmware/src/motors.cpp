/*
 * motors.cpp - L298N, two motors, PWM on the IN pins (ESP32 LEDC). See motors.h.
 */
#include "motors.h"

#include <Arduino.h>
#include <math.h>
#include <stdio.h>

#include "motor_ramp.h"

/* 20 kHz: above hearing, so the motors do not whine (at 1 kHz they did). The L298N copes up
   to about 25 kHz; try 15000-25000 in platformio.ini (-D MOTOR_PWM_HZ=...) if needed. */
#ifndef MOTOR_PWM_HZ
#define MOTOR_PWM_HZ  20000
#endif
#define PWM_BITS  10                 /* 1024 steps; 20 kHz x 1024 fits the 80 MHz PWM clock */
#define PWM_FULL  (1 << PWM_BITS)   /* 1024 = fully on (1023 would leave a tiny off pulse) */

typedef struct {
    int fwd_pin, rev_pin;
    double target;   /* wanted, -100..100 */
    double now;      /* output now (ramped) */
} motor_t;

static motor_t left = { PIN_LEFT_FWD, PIN_LEFT_REV, 0, 0 };
static motor_t right = { PIN_RIGHT_FWD, PIN_RIGHT_REV, 0, 0 };
static char state[32] = "L +0% R +0%";

static void out(int pin, double pct)
{
    ledcWrite(pin, (uint32_t)lround(pct * PWM_FULL / 100.0));   /* core 3+: ledcWrite by pin */
}

/* > 0 forward, < 0 backwards, 0 off (both inputs low: coasts). */
static void apply(void)
{
    const motor_t *ms[] = { &left, &right };
    for (const motor_t *m : ms) {
        out(m->fwd_pin, m->now > 0 ? m->now : 0);
        out(m->rev_pin, m->now < 0 ? -m->now : 0);
    }
    snprintf(state, sizeof(state), "L %+.0f%% R %+.0f%%", left.now, right.now);
}

void motors_begin(void)
{
    const int pins[] = { PIN_LEFT_FWD, PIN_LEFT_REV, PIN_RIGHT_FWD, PIN_RIGHT_REV };
    for (int pin : pins) {
        digitalWrite(pin, LOW);
        pinMode(pin, OUTPUT);
        ledcAttach(pin, MOTOR_PWM_HZ, PWM_BITS);   /* a free LEDC channel per pin */
        ledcWrite(pin, 0);
    }
    motors_stop();
}

void motors_set(int l, int r)
{
    left.target = l;
    right.target = r;
}

void motors_update(double dt)
{
    double step = MOTOR_RAMP_PCT_S * dt;
    left.now = motor_ramp(left.now, left.target, step, MOTOR_MIN_PCT);
    right.now = motor_ramp(right.now, right.target, step, MOTOR_MIN_PCT);
    apply();
}

void motors_stop(void)
{
    left.target = left.now = 0;
    right.target = right.now = 0;
    apply();
}

const char *motors_state(void) { return state; }
