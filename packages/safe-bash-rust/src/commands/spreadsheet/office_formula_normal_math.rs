// Error-function approximation adapted from Sun fdlibm (via musl src/math/erf.c).
// Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
// Developed at SunPro, a Sun Microsystems, Inc. business.
// Permission to use, copy, modify, and distribute this software is freely
// granted, provided that this notice is preserved.

use safe_bash_command_awk::power::EXP_TABLE;

fn polynomial(x: f64, coefficients: &[f64]) -> f64 {
    coefficients
        .iter()
        .rev()
        .fold(0., |sum, coefficient| sum * x + coefficient)
}

pub(super) fn cdf(x: f64) -> f64 {
    0.5 * erfc(-x * std::f64::consts::FRAC_1_SQRT_2)
}

pub(super) fn erf(x: f64) -> f64 {
    let absolute = x.abs();
    if absolute < 0.84375 {
        // Subtracting erfc from one discards tiny nonzero arguments.
        let z = x * x;
        return x + x * polynomial(z, &PP) / polynomial(z, &QQ);
    }
    (1. - erfc(absolute)).copysign(x)
}

pub(super) fn erfc(x: f64) -> f64 {
    if x.is_nan() {
        return x;
    }
    let absolute = x.abs();
    let high = (absolute.to_bits() >> 32) as u32;
    if high < 0x3feb0000 {
        if high < 0x3c700000 {
            return 1. - x;
        }
        let z = x * x;
        let ratio = polynomial(z, &PP) / polynomial(z, &QQ);
        return if x < 0. || high < 0x3fd00000 {
            1. - (x + x * ratio)
        } else {
            0.5 - (x - 0.5 + x * ratio)
        };
    }
    let result = if high < 0x3ff40000 {
        let z = absolute - 1.;
        1. - ERX - polynomial(z, &PA) / polynomial(z, &QA)
    } else if high < 0x403c0000 {
        let z = 1. / (absolute * absolute);
        let ratio = if high < 0x4006db6d {
            polynomial(z, &RA) / polynomial(z, &SA)
        } else {
            polynomial(z, &RB) / polynomial(z, &SB)
        };
        let truncated = f64::from_bits(absolute.to_bits() & 0xffff_ffff_0000_0000);
        exp(-truncated * truncated - 0.5625)
            * exp((truncated - absolute) * (truncated + absolute) + ratio)
            / absolute
    } else {
        0.
    };
    if x < 0. { 2. - result } else { result }
}

const ERX: f64 = 0.8450629115104675;
const PP: [f64; 5] = [
    0.12837916709551256,
    -0.3250421072470015,
    -0.02848174957559851,
    -0.005770270296489442,
    -2.3763016656650163e-05,
];
const QQ: [f64; 6] = [
    1.0,
    0.39791722395915535,
    0.0650222499887673,
    0.005081306281875766,
    0.00013249473800432164,
    -3.960228278775368e-06,
];
const PA: [f64; 7] = [
    -0.0023621185607526594,
    0.41485611868374833,
    -0.3722078760357013,
    0.31834661990116175,
    -0.11089469428239668,
    0.035478304325618236,
    -0.002166375594868791,
];
const QA: [f64; 7] = [
    1.0,
    0.10642088040084423,
    0.540397917702171,
    0.07182865441419627,
    0.12617121980876164,
    0.01363708391202905,
    0.011984499846799107,
];
const RA: [f64; 8] = [
    -0.009864944034847148,
    -0.6938585727071818,
    -10.558626225323291,
    -62.375332450326006,
    -162.39666946257347,
    -184.60509290671104,
    -81.2874355063066,
    -9.814329344169145,
];
const SA: [f64; 9] = [
    1.0,
    19.651271667439257,
    137.65775414351904,
    434.56587747522923,
    645.3872717332679,
    429.00814002756783,
    108.63500554177944,
    6.570249770319282,
    -0.0604244152148581,
];
const RB: [f64; 7] = [
    -0.0098649429247001,
    -0.799283237680523,
    -17.757954917754752,
    -160.63638485582192,
    -637.5664433683896,
    -1025.0951316110772,
    -483.5191916086514,
];
const SB: [f64; 8] = [
    1.0,
    30.33806074348246,
    325.7925129965739,
    1536.729586084437,
    3199.8582195085955,
    2553.0504064331644,
    474.52854120695537,
    -22.44095244658582,
];

// Wichura AS 241, using the coefficients and evaluation order in Calc 24.8.
pub(super) fn inverse(p: f64) -> f64 {
    let q = p - 0.5;
    if q.abs() <= 0.425 {
        let t = 0.180625 - q * q;
        return q * polynomial(t, &A) / polynomial(t, &B);
    }
    inverse_tail((if q > 0. { 1. - p } else { p }).ln()).copysign(q)
}

// Lower-tail inverse for p < 0.075, supplied as log(p) to retain subnormal tails.
pub(super) fn inverse_tail(logp: f64) -> f64 {
    let t = (-logp).sqrt();
    let value = if t <= 5. {
        polynomial(t - 1.6, &C) / polynomial(t - 1.6, &D)
    } else {
        polynomial(t - 5., &E) / polynomial(t - 5., &F)
    };
    -value
}
const A: [f64; 8] = [
    3.3871328727963665,
    133.14166789178438,
    1971.5909503065513,
    13731.69376550946,
    45921.95393154987,
    67265.7709270087,
    33430.57558358813,
    2509.0809287301227,
];
const B: [f64; 8] = [
    1.0,
    42.31333070160091,
    687.1870074920579,
    5394.196021424751,
    21213.794301586597,
    39307.89580009271,
    28729.085735721943,
    5226.495278852854,
];
const C: [f64; 8] = [
    1.4234371107496835,
    4.630337846156546,
    5.769497221460691,
    3.6478483247632045,
    1.2704582524523684,
    0.2417807251774506,
    0.022723844989269184,
    0.0007745450142783414,
];
const D: [f64; 8] = [
    1.0,
    2.053191626637759,
    1.6763848301838038,
    0.6897673349851,
    0.14810397642748008,
    0.015198666563616457,
    0.0005475938084995345,
    1.0507500716444169e-09,
];
const E: [f64; 8] = [
    6.657904643501103,
    5.463784911164114,
    1.7848265399172913,
    0.29656057182850487,
    0.026532189526576124,
    0.0012426609473880784,
    2.7115555687434876e-05,
    2.0103343992922881e-07,
];
const F: [f64; 8] = [
    1.0,
    0.599832206555888,
    0.1369298809227358,
    0.014875361290850615,
    0.0007868691311456133,
    1.8463183175100548e-05,
    1.421511758316446e-07,
    2.0442631033899397e-15,
];

pub(super) fn density(x: f64) -> f64 {
    0.3989422804014327 * exp(-(x * x) / 2.)
}

pub(super) fn gauss(x: f64) -> f64 {
    let absolute = x.abs();
    let integer = super::super::rounding::approximate(absolute).floor();
    // Calc's x86_64 double-to-u16 cast truncates via a signed 32-bit integer.
    let region = if integer <= i32::MAX as f64 {
        integer as i32 as u16
    } else {
        0
    };
    let (coefficients, argument): (&[f64], _) = match region {
        0 => (&T0, absolute * absolute),
        1..=2 => (&T2, absolute - 2.),
        3..=4 => (&T4, absolute - 4.),
        _ => (&[-1., 1., -3., 15., -105.], 1. / (absolute * absolute)),
    };
    let mut value = *coefficients.last().unwrap();
    for coefficient in coefficients[..coefficients.len() - 1].iter().rev() {
        let mut sum = super::super::summation::Sum::default();
        sum.add(value * argument);
        sum.add(*coefficient);
        value = sum.total();
    }
    let value = match region {
        0 => value * absolute,
        1..=4 => value,
        _ => 0.5 + density(absolute) * value / absolute,
    };
    if x < 0. { -value } else { value }
}
const T0: [f64; 12] = [
    0.3989422804014327,
    -0.06649038006690546,
    0.00997355701003582,
    -0.00118732821548045,
    0.00011543468761616,
    -9.4446562595e-06,
    6.6596935163e-07,
    -4.122667415e-08,
    2.27352982e-09,
    1.1301172e-10,
    5.11243e-12,
    -2.1218e-13,
];
const T2: [f64; 24] = [
    0.4772498680518208,
    0.05399096651318805,
    -0.05399096651318805,
    0.02699548325659403,
    -0.00449924720943234,
    -0.00224962360471617,
    0.0013497741628297,
    -0.0001178374269137,
    -0.00011515930357476,
    3.704737285544e-05,
    2.82690796889e-06,
    -3.54513195524e-06,
    3.7669563126e-07,
    1.9202407921e-07,
    -5.22690859e-08,
    -4.91799345e-09,
    3.66377919e-09,
    -1.5981997e-10,
    -1.7381238e-10,
    2.624031e-11,
    5.60919e-12,
    -1.72127e-12,
    -8.634e-14,
    7.894e-14,
];
const T4: [f64; 21] = [
    0.4999683287581669,
    0.00013383022576489,
    -0.00026766045152977,
    0.00033457556441221,
    -0.00028996548915725,
    0.00018178605666397,
    -8.252863922168e-05,
    2.551802519049e-05,
    -3.91665839292e-06,
    -7.4018205222e-07,
    6.4422023359e-07,
    -1.737015534e-07,
    9.09595465e-09,
    9.44943118e-09,
    -3.29957075e-09,
    2.9492075e-10,
    1.1874477e-10,
    -4.420396e-11,
    3.61422e-12,
    1.43638e-12,
    -4.5848e-13,
];

// Portable exponential adapted from musl's exp.c and exp_data.c.
// Copyright (c) 2018, Arm Limited.
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
// THE SOFTWARE.
pub(in super::super) fn exp(x: f64) -> f64 {
    let absolute = x.abs();
    if absolute < 5.551115123125783e-17 {
        return 1. + x;
    }
    if !x.is_finite() {
        return if x == f64::NEG_INFINITY { 0. } else { 1. + x };
    }
    if absolute >= 1024. {
        return if x < 0. { 0. } else { f64::INFINITY };
    }
    // Reduce x = k * ln(2)/128 + r, with |r| <= ln(2)/256.
    let rounded = x * 184.6649652337873 + 6755399441055744.0;
    let ki = rounded.to_bits();
    let kd = rounded - 6755399441055744.0;
    let r = x + kd * -0.005415212348111709 + kd * -1.2864023111638346e-14;
    let [tail, scale_bits] = EXP_TABLE[(ki % 128) as usize];
    let mut scale_bits = scale_bits.wrapping_add(ki << 45);
    let r2 = r * r;
    let correction = f64::from_bits(tail)
        + r
        + r2 * (0.49999999999996786 + r * 0.16666666666665886)
        + r2 * r2 * (0.0416666808410674 + r * 0.008333335853059549);
    if absolute < 512. {
        let scale = f64::from_bits(scale_bits);
        return scale + scale * correction;
    }
    if ki & 0x8000_0000 == 0 {
        scale_bits = scale_bits.wrapping_sub(1009 << 52);
        let scale = f64::from_bits(scale_bits);
        return f64::from_bits((1023 + 1009) << 52) * (scale + scale * correction);
    }
    scale_bits = scale_bits.wrapping_add(1022 << 52);
    let scale = f64::from_bits(scale_bits);
    let mut value = scale + scale * correction;
    if value < 1. {
        // Round once at subnormal precision before scaling to avoid double rounding.
        let low = scale - value + scale * correction;
        let high = 1. + value;
        let low = 1. - high + value + low;
        value = high + low - 1.;
    }
    f64::MIN_POSITIVE * value
}
