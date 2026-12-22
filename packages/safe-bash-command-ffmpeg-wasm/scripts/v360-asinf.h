/* e_asinf.c -- float version of e_asin.c.
 */

/*
 * ====================================================
 * Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
 *
 * Developed at SunPro, a Sun Microsystems, Inc. business.
 * Permission to use, copy, modify, and distribute this
 * software is freely granted, provided that this notice
 * is preserved.
 * ====================================================
 */

/*
  Modifications for single precision expansion are
  Copyright (C) 2001 Stephen L. Moshier <moshier@na-net.ornl.gov>
  and are incorporated herein by permission of the author.  The author
  reserves the right to distribute this material elsewhere under different
  copying permissions.  These modifications are distributed here under
  the following terms:

    This library is free software; you can redistribute it and/or
    modify it under the terms of the GNU Lesser General Public
    License as published by the Free Software Foundation; either
    version 2.1 of the License, or (at your option) any later version.

    This library is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU
    Lesser General Public License for more details.

    You should have received a copy of the GNU Lesser General Public
    License along with this library; if not, see
    <https://www.gnu.org/licenses/>.  */

// Adapted from glibc 2.35 e_asinf.c. Keep native single-precision rounding
// for cubemap face selection at corner ties; other projections use libc asinf.
static float v360_asinf(float x)
{
    const float pio2_hi = 1.57079637050628662109375f;
    const float pio2_lo = -4.37113900018624283e-8f;
    const float pio4_hi = 0.785398185253143310546875f;
    // asin(x) = x + x^3 p(x^2), |x| <= 0.5; peak relative error 4.8e-9.
    const float p0 = 1.666675248e-1f, p1 = 7.495297643e-2f;
    const float p2 = 4.547037598e-2f, p3 = 2.417951451e-2f, p4 = 4.216630880e-2f;
    union { float f; uint32_t i; } bits = { .f = x };
    const uint32_t magnitude = bits.i & 0x7fffffff;
    float t, w, p, q, c, s;

    if (magnitude == 0x3f800000)
        return x * pio2_hi + x * pio2_lo;
    if (magnitude > 0x3f800000)
        return (x - x) / (x - x);
    if (magnitude < 0x3f000000) {
        if (magnitude < 0x32000000)
            return x;
        t = x * x;
        w = t * (p0 + t * (p1 + t * (p2 + t * (p3 + t * p4))));
        return x + x * w;
    }

    t = (1.f - fabsf(x)) * 0.5f;
    p = t * (p0 + t * (p1 + t * (p2 + t * (p3 + t * p4))));
    s = sqrtf(t);
    if (magnitude >= 0x3f79999a) {
        t = pio2_hi - (2.f * (s + s * p) - pio2_lo);
    } else {
        bits.f = s;
        bits.i &= 0xfffff000;
        w = bits.f;
        c = (t - w * w) / (s + w);
        p = 2.f * s * p - (pio2_lo - 2.f * c);
        q = pio4_hi - 2.f * w;
        t = pio4_hi - (p - q);
    }
    return x > 0.f ? t : -t;
}
