use super::{BcVal, format_big_with_scale};
use num_bigint_dig::BigUint;
use num_traits::{Pow, Zero};

pub(super) fn exponential(value: &BcVal, scale: usize) -> BcVal {
    // Preserve the existing overflow behavior instead of allocating an
    // unbounded integer result for a very large positive argument.
    if !value.val.exp().is_finite() {
        return BcVal::from_f64_scaled(value.val.exp(), scale);
    }
    // e^(-3*n) < 10^(-n): these inputs truncate to zero at this scale.
    if value.neg && value.val < -3.0 * (scale as f64 + 1.0) {
        return BcVal {
            scale,
            ..BcVal::default()
        };
    }

    // Reserve digits for the integer part and rounding during squaring.
    // Retain the input scale too, including tiny negative inputs near one.
    let precision = (scale + value.val.abs().ceil() as usize).max(value.scale) + 16;
    let ten = BigUint::from(10u8);
    let unit = (&ten).pow(precision);
    let mut x = BigUint::from_radix_be(value.coefficient.as_ref().unwrap(), 10).unwrap()
        * (&ten).pow(precision - value.scale);
    let mut squares = 0;
    while x > unit {
        x /= 2u8;
        squares += 1;
    }

    // e^x = 1 + x + x^2/2! + ... with 0 <= x <= 1.
    let mut term = unit.clone();
    let mut result = unit.clone();
    for denominator in 1u64.. {
        term = term * &x / &unit / denominator;
        if term.is_zero() {
            break;
        }
        result += &term;
    }
    if value.neg {
        result = &unit * &unit / result;
    }
    for _ in 0..squares {
        result = &result * &result / &unit;
    }
    result /= (&ten).pow(precision - scale);
    let digits = result.to_radix_be(10);
    BcVal {
        val: format_big_with_scale(&digits, scale, false)
            .parse()
            .unwrap_or(0.0),
        coefficient: Some(digits),
        neg: false,
        scale,
        is_void: false,
    }
}
