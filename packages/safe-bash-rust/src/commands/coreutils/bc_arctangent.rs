use super::{BcEnv, BcVal, apply_bc_binop, format_big_with_scale};
use num_bigint_dig::BigInt;
use num_traits::{Pow, Zero};

fn reciprocal_series(inverse: u32, unit: &BigInt) -> BigInt {
    let mut power = unit / inverse;
    let mut sum = power.clone();
    for denominator in (3u64..).step_by(2) {
        power = -power / (inverse * inverse);
        let term = &power / denominator;
        if term.is_zero() {
            break;
        }
        sum += term;
    }
    sum
}

pub(super) fn arctangent(value: &BcVal, scale: usize) -> BcVal {
    let mut math = BcEnv {
        scale: scale + 3,
        ..BcEnv::default()
    };
    let one = BcVal::from_i64(1);
    let fifth = BcVal {
        val: 0.2,
        scale: 1,
        ..BcVal::from_i64(2)
    };
    let mut x = value.clone();
    x.neg = false;
    x.val = x.val.abs();
    let mut excess = apply_bc_binop(&x, &fifth, "-", &mut math);
    let is_one = !apply_bc_binop(&x, &one, "-", &mut math).is_truthy();

    // GNU bc supplies full-precision values at 1 and .2 through scale 60.
    // Compute those values instead of storing a fixed decimal digit table.
    if scale <= 60 && (is_one || !excess.is_truthy()) {
        let unit = BigInt::from(10u8).pow(scale + 10);
        let mut result = reciprocal_series(5, &unit);
        if is_one {
            // Machin's identity: atan(1) = 4*atan(1/5) - atan(1/239).
            result = 4u8 * result - reciprocal_series(239, &unit);
        }
        result /= BigInt::from(10u8).pow(10usize);
        let (_, digits) = result.to_radix_be(10);
        let neg = value.neg && !result.is_zero();
        return BcVal {
            val: format_big_with_scale(&digits, scale, neg)
                .parse()
                .unwrap_or(0.0),
            coefficient: Some(digits),
            scale,
            neg,
            is_void: false,
        };
    }

    let mut offset = BcVal::default();
    if !excess.neg && excess.is_truthy() {
        let step = arctangent(&fifth, scale + 5);
        // atan(x) = atan(.2) + atan((x-.2)/(1+.2*x)). This takes
        // at most eight reductions, even for arbitrarily large inputs.
        while !excess.neg && excess.is_truthy() {
            let denominator = apply_bc_binop(&x, &fifth, "*", &mut math);
            let denominator = apply_bc_binop(&one, &denominator, "+", &mut math);
            x = apply_bc_binop(&excess, &denominator, "/", &mut math);
            offset = apply_bc_binop(&offset, &step, "+", &mut math);
            excess = apply_bc_binop(&x, &fifth, "-", &mut math);
        }
    }

    // Retain bc's intermediate scales, including truncation for tiny inputs.
    let square = apply_bc_binop(&x, &x, "*", &mut math);
    let square = apply_bc_binop(&BcVal::default(), &square, "-", &mut math);
    let mut power = x.clone();
    let mut sum = x;
    for denominator in (3i64..).step_by(2) {
        power = apply_bc_binop(&power, &square, "*", &mut math);
        let term = apply_bc_binop(&power, &BcVal::from_i64(denominator), "/", &mut math);
        if !term.is_truthy() {
            break;
        }
        sum = apply_bc_binop(&sum, &term, "+", &mut math);
    }
    sum = apply_bc_binop(&offset, &sum, "+", &mut math);
    math.scale = scale;
    let sign = BcVal::from_i64(if value.neg { -1 } else { 1 });
    apply_bc_binop(&sum, &sign, "/", &mut math)
}
