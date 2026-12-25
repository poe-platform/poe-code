use super::{BcEnv, BcVal, apply_bc_binop, format_big_with_scale};
use num_bigint_dig::BigInt;
use num_traits::{Pow, Zero};

fn quarter_pi(scale: usize) -> BcVal {
    // Machin's identity: pi/4 = 4*atan(1/5) - atan(1/239).
    // Guard digits absorb truncation in the convergent arctangent series.
    let unit = BigInt::from(10u8).pow(scale + 10);
    let mut result = BigInt::zero();
    for (inverse, factor) in [(5u32, 4i32), (239, -1)] {
        let mut power = &unit / inverse;
        let mut sum = power.clone();
        for denominator in (3u64..).step_by(2) {
            power = -power / (inverse * inverse);
            let term = &power / denominator;
            if term.is_zero() {
                break;
            }
            sum += term;
        }
        result += sum * factor;
    }
    result /= BigInt::from(10u8).pow(10usize);
    let (_, digits) = result.to_radix_be(10);
    BcVal {
        val: format_big_with_scale(&digits, scale, false)
            .parse()
            .unwrap_or(0.0),
        coefficient: Some(digits),
        scale,
        neg: false,
        is_void: false,
    }
}

pub(super) fn sine(value: &BcVal, scale: usize) -> BcVal {
    // Match bc's intermediate scales, including its truncation for tiny inputs.
    let quarter_pi = quarter_pi(scale + scale / 10 + 2);
    let mut math = BcEnv::default();
    let one = BcVal::from_i64(1);
    let four = BcVal::from_i64(4);
    let mut x = value.clone();
    x.neg = false;
    x.val = x.val.abs();

    // Reduce to [-pi/2, pi/2] using exact integer quotients. Keep the parity
    // of the number of half-turns even when the input exceeds f64 precision.
    let turns = apply_bc_binop(&x, &quarter_pi, "/", &mut math);
    let turns = apply_bc_binop(&turns, &BcVal::from_i64(2), "+", &mut math);
    let turns = apply_bc_binop(&turns, &four, "/", &mut math);
    let odd = turns.coefficient.as_ref().unwrap().last().unwrap() % 2 == 1;
    let offset = apply_bc_binop(&four, &turns, "*", &mut math);
    let offset = apply_bc_binop(&offset, &quarter_pi, "*", &mut math);
    x = apply_bc_binop(&x, &offset, "-", &mut math);
    if odd {
        x = apply_bc_binop(&BcVal::default(), &x, "-", &mut math);
    }

    math.scale = scale + 2;
    let square = apply_bc_binop(&x, &x, "*", &mut math);
    let square = apply_bc_binop(&BcVal::default(), &square, "-", &mut math);
    let mut term = x.clone();
    let mut sum = x;
    for denominator in (3i64..).step_by(2) {
        let divisor = BcVal::from_i64(denominator * (denominator - 1));
        let factor = apply_bc_binop(&square, &divisor, "/", &mut math);
        term = apply_bc_binop(&term, &factor, "*", &mut math);
        if !term.is_truthy() {
            break;
        }
        sum = apply_bc_binop(&sum, &term, "+", &mut math);
    }
    if value.neg {
        sum = apply_bc_binop(&BcVal::default(), &sum, "-", &mut math);
    }
    math.scale = scale;
    apply_bc_binop(&sum, &one, "/", &mut math)
}
