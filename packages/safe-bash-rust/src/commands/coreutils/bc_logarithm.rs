use super::{BcVal, format_big_with_scale};
use num_bigint_dig::{BigInt, Sign};
use num_traits::{Pow, Zero};

pub(super) fn logarithm(digits: &[u8], input_scale: usize, scale: usize) -> BcVal {
    // Preserve corrections near one as well as guard digits for the series.
    let precision = scale + input_scale + 32;
    let ten = BigInt::from(10u8);
    let unit = (&ten).pow(precision);

    // Normalize the exact ratio to [1, 2) before fixed-point conversion, so
    // tiny inputs cannot disappear and large inputs converge just as quickly.
    let mut numerator = BigInt::from_radix_be(Sign::Plus, digits, 10).unwrap();
    let mut denominator = (&ten).pow(input_scale);
    let mut shifts = 0i64;
    while numerator >= 2u8 * &denominator {
        denominator *= 2u8;
        shifts += 1;
    }
    while numerator < denominator {
        numerator *= 2u8;
        shifts -= 1;
    }

    // ln(x) = 2*(z + z^3/3 + z^5/5 + ...), z = (x-1)/(x+1).
    // Range reduction keeps 0 <= z <= 1/3.
    let series = |value: BigInt| {
        let z = (&value - &unit) * &unit / (&value + &unit);
        let square = &z * &z / &unit;
        let mut power = z;
        let mut sum = power.clone();
        for divisor in (3u64..).step_by(2) {
            power = power * &square / &unit;
            let term = &power / divisor;
            if term.is_zero() {
                break;
            }
            sum += term;
        }
        2u8 * sum
    };
    let mut result = series(numerator * &unit / denominator);
    if shifts != 0 {
        result += shifts * series(2u8 * &unit);
    }
    result /= (&ten).pow(precision - scale);
    let (sign, digits) = result.to_radix_be(10);
    let neg = sign == Sign::Minus;
    BcVal {
        val: format_big_with_scale(&digits, scale, neg)
            .parse()
            .unwrap_or(0.0),
        coefficient: Some(digits),
        neg,
        scale,
        is_void: false,
    }
}
