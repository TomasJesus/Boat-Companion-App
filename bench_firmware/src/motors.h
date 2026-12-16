/*
 * motors.h - the two propeller motors through the L298N (differential steering).
 *
 * Wiring (bench_firmware/README.md): LEFT motor = IN1 (D5) / IN2 (D4) = L298N OUT1 / OUT2,
 * RIGHT motor = IN3 (D3) / IN4 (D2) = OUT3 / OUT4. ENA / ENB jumpers on: speed is PWM on the
 * IN pins. If a motor turns the wrong way, swap its two wires at the L298N output.
 *
 * Power in percent, signed: + forward, - backwards. Changes are ramped (motor_ramp.h) for
 * smooth starts, stops and reversals; motors_stop() stops at once (disarm, E-stop).
 */
#ifndef MOTORS_H
#define MOTORS_H

#define PIN_LEFT_FWD   D5   /* IN1 */
#define PIN_LEFT_REV   D4   /* IN2 */
#define PIN_RIGHT_FWD  D3   /* IN3 */
#define PIN_RIGHT_REV  D2   /* IN4 */

#define MOTOR_MIN_PCT     20   /* the motors do not spin below this */
#define MOTOR_RAMP_PCT_S  50   /* ramp: percent per second (0 -> 100 % in about 2 s) */

void motors_begin(void);                /* pins as outputs, everything off. Call first in setup() */
void motors_set(int left, int right);   /* targets, -100..100 %, reached by motors_update() */
void motors_update(double dt);          /* every loop: ramps the outputs towards the targets */
void motors_stop(void);                 /* off at once, no ramp (safety) */
const char *motors_state(void);         /* "L +45% R -30%" (for the debug output) */

#endif /* MOTORS_H */
