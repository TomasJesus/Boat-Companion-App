/*
 * motor_ramp.h - smooth motor power changes with a minimum power (plain C, unit-tested).
 */
#ifndef MOTOR_RAMP_H
#define MOTOR_RAMP_H

#ifdef __cplusplus
extern "C" {
#endif

/* One step from the power `now` towards `target` (percent, + forward, - backwards), at most
   `step` percent. A running motor never gets less than `min` (it would not spin): it starts at
   min, and slowing down below min means off. Reversing goes down to off, then up the other way.
   The result is 0 or min..100 in either direction. */
double motor_ramp(double now, double target, double step, double min);

#ifdef __cplusplus
}
#endif

#endif /* MOTOR_RAMP_H */
