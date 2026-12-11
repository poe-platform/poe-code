// Adapted from fdlibm s_log1p.c, https://netlib.org/fdlibm/s_log1p.c.
// Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
// Developed at SunPro, a Sun Microsystems, Inc. business.
// Permission to use, copy, modify, and distribute this software is freely
// granted, provided that this notice is preserved.

// Public-package calculations use JavaScript Math.log1p rounding, unlike the spreadsheet
// LN1P function's higher-precision series in office_formula_log1p.rs.
pub(in super::super) fn log1p(x: f64) -> f64 {
    if x == -1. {
        return f64::NEG_INFINITY;
    }
    if x < -1. {
        return f64::NAN;
    }
    if !x.is_finite() {
        return x;
    }
    let high = (x.to_bits() >> 32) as i32;
    let absolute = high & 0x7fffffff;
    let (mut k, mut f, mut correction, mut fraction) = (1, 0., 0., 0);
    if high < 0x3fda827a {
        if absolute < 0x3e200000 {
            return if absolute < 0x3c900000 {
                x
            } else {
                x - x * x * 0.5
            };
        }
        if high > 0 || high <= 0xbfd2bec4_u32 as i32 {
            k = 0;
            f = x;
            fraction = 1;
        }
    }
    if k != 0 {
        let u = if high < 0x43400000 { 1. + x } else { x };
        fraction = (u.to_bits() >> 32) as i32;
        k = (fraction >> 20) - 1023;
        if high < 0x43400000 {
            correction = if k > 0 { 1. - (u - x) } else { x - (u - 1.) } / u;
        }
        fraction &= 0x000fffff;
        let normalized = if fraction < 0x6a09e {
            fraction | 0x3ff00000
        } else {
            k += 1;
            let normalized = fraction | 0x3fe00000;
            fraction = (0x00100000 - fraction) >> 2;
            normalized
        };
        f = f64::from_bits(((normalized as u64) << 32) | (u.to_bits() & 0xffffffff)) - 1.;
    }
    let half_square = 0.5 * f * f;
    let high_log_two = f64::from(k) * 0.6931471803691238;
    let low_log_two = f64::from(k) * 1.9082149292705877e-10 + correction;
    if fraction == 0 {
        if f == 0. {
            return if k == 0 {
                0.
            } else {
                high_log_two + low_log_two
            };
        }
        let r = half_square * (1. - 0.6666666666666666 * f);
        return if k == 0 {
            f - r
        } else {
            high_log_two - ((r - low_log_two) - f)
        };
    }
    let s = f / (2. + f);
    let z = s * s;
    let r = z
        * (0.6666666666666735
            + z * (0.3999999999940942
                + z * (0.2857142874366239
                    + z * (0.22222198432149784
                        + z * (0.1818357216161805
                            + z * (0.15313837699209373 + z * 0.14798198605116586))))));
    if k == 0 {
        f - (half_square - s * (half_square + r))
    } else {
        high_log_two - ((half_square - (s * (half_square + r) + low_log_two)) - f)
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn javascript_bits_at_reduction_and_domain_boundaries() {
        for (x, bits) in [
            (-1., 0xfff0000000000000),
            (-0.9999999999999999, 0xc0425e4f7b2737fa),
            (-0.5, 0xbfe62e42fefa39ef),
            (-0.222, 0xbfd010dae90f364e),
            (-1e-10, 0xbddb7cdfd9dda4e3),
            (-f64::from_bits(1), 0x8000000000000001),
            (-0., 0x8000000000000000),
            (0., 0),
            (f64::from_bits(1), 1),
            (1e-10, 0x3ddb7cdfd9d1d693),
            (0.4142135623730951, 0x3fd62e42fefa39f0),
            (0.5, 0x3fd9f323ecbf984c),
            (1., 0x3fe62e42fefa39ef),
            (1.881, 0x3ff0ee218a8a1e56),
            (2.018, 0x3ff1ac6b22d07d7d),
            (9007199254740992., 0x40425e4f7b2737fa),
            (18014398509481984., 0x4042b708872320e2),
            (f64::MAX, 0x40862e42fefa39ef),
            (f64::INFINITY, 0x7ff0000000000000),
        ] {
            assert_eq!(super::log1p(x).to_bits(), bits, "{x}");
        }
        for x in [f64::NAN, f64::NEG_INFINITY, -2.] {
            assert!(super::log1p(x).is_nan());
        }
    }
}
