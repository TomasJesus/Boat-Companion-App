/*
 * motor_ramp.c - see motor_ramp.h.
 */
#include "motor_ramp.h"

#include <math.h>

static double limit(double x, double lo, double hi) { return x < lo ? lo : x > hi ? hi : x; }

double motor_ramp(double now, double target, double step, double min)
{
    target = limit(target, -100.0, 100.0);
    if (target != 0.0 && fabs(target) < min) target = copysign(min, target);

    if (now == 0.0) return target == 0.0 ? 0.0 : copysign(min, target);   /* start at min */

    if (target == 0.0 || (target > 0.0) != (now > 0.0)) {   /* stopping or reversing */
        double n = fabs(now) - step;
        return n < min ? 0.0 : copysign(n, now);
    }
    return now + limit(target - now, -step, step);   /* same direction: stays >= min */
}
