/*
 * motors.h - the two propeller motors through the L298N (differential steering).
 *
 * Wiring (bench_firmware/README.md): LEFT motor = IN1 (D5) / IN2 (D4) = L298N OUT1 / OUT2,
 * RIGHT motor = IN3 (D3) / IN4 (D2) = OUT3 / OUT4. ENA / ENB jumpers on: speed is PWM on the
 * IN pins. If a motor turns the wrong way, swap its two wires at the L298N output.
 */
#ifndef MOTORS_H
#define MOTORS_H

#define PIN_LEFT_FWD   D5   /* IN1 */
#define PIN_LEFT_REV   D4   /* IN2 */
#define PIN_RIGHT_FWD  D3   /* IN3 */
#define PIN_RIGHT_REV  D2   /* IN4 */

void motors_begin(void);              /* pins as outputs, everything off. Call first in setup() */
void motors_off(void);
void motors_forward(int pct);         /* both forward at pct % (0..100) */
void motors_turn(int dir, int pct);   /* on the spot: dir +1 right (clockwise), -1 left */
const char *motors_state(void);       /* "off", "forward 50%", "turn right 50%" (for the debug output) */

#endif /* MOTORS_H */
