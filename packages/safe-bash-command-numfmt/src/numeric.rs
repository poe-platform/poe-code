use num_bigint_dig::BigInt;
use num_traits::{Pow, Signed, Zero};
use std::cmp::Ordering;

// GNU numfmt computes with the 64-bit significand of an extended-precision float.
#[derive(Clone, Debug)]
pub struct Binary {
    pub coefficient: BigInt,
    pub exponent: i32,
    pub negative_zero: bool,
}

#[derive(Clone, Copy, Debug)]
pub enum Rounding {
    Up,
    Down,
    FromZero,
    TowardsZero,
    Nearest,
}

const INFINITY: i32 = 16384;

pub fn binary(mut numerator: BigInt, mut denominator: BigInt, exponent: i32) -> Binary {
    if numerator.is_zero() {
        return Binary {
            coefficient: numerator,
            exponent: 0,
            negative_zero: false,
        };
    }
    let negative = numerator.is_negative() != denominator.is_negative();
    numerator = numerator.abs();
    denominator = denominator.abs();
    let mut shift = numerator.bits() as i32 - denominator.bits() as i32;
    if if shift >= 0 {
        numerator < &denominator << shift as usize
    } else {
        (&numerator << (-shift) as usize) < denominator
    } {
        shift -= 1;
    }
    let target = (shift + exponent - 63).max(-16445);
    let adjustment = exponent - target;
    if adjustment >= 0 {
        numerator <<= adjustment as usize;
    } else {
        denominator <<= (-adjustment) as usize;
    }
    let rounded = quotient_even(numerator, denominator);
    if target > 16320 || target == 16320 && rounded.bits() > 64 {
        return Binary {
            coefficient: if negative { (-1).into() } else { 1.into() },
            exponent: INFINITY,
            negative_zero: false,
        };
    }
    let negative_zero = negative && rounded.is_zero();
    Binary {
        coefficient: if negative { -rounded } else { rounded },
        exponent: target,
        negative_zero,
    }
}

fn quotient_even(numerator: BigInt, denominator: BigInt) -> BigInt {
    let mut rounded = &numerator / &denominator;
    let remainder = numerator % &denominator;
    let twice = remainder << 1;
    if twice > denominator || twice == denominator && (&rounded & BigInt::from(1)) != BigInt::zero()
    {
        rounded += 1;
    }
    rounded
}

pub fn add(left: &Binary, right: &Binary) -> Binary {
    if left.coefficient.is_zero() && right.coefficient.is_zero() {
        return Binary {
            coefficient: 0.into(),
            exponent: 0,
            negative_zero: left.negative_zero && right.negative_zero,
        };
    }
    if left.coefficient.is_zero() {
        return right.clone();
    }
    if right.coefficient.is_zero() {
        return left.clone();
    }
    let exponent = left.exponent.min(right.exponent);
    binary(
        (&left.coefficient << (left.exponent - exponent) as usize)
            + (&right.coefficient << (right.exponent - exponent) as usize),
        1.into(),
        exponent,
    )
}

pub fn multiply(left: &Binary, right: &Binary) -> Binary {
    if left.coefficient.is_zero() || right.coefficient.is_zero() {
        return Binary {
            coefficient: 0.into(),
            exponent: 0,
            negative_zero: left.negative() != right.negative(),
        };
    }
    if left.exponent == INFINITY || right.exponent == INFINITY {
        return Binary {
            coefficient: if left.negative() != right.negative() {
                (-1).into()
            } else {
                1.into()
            },
            exponent: INFINITY,
            negative_zero: false,
        };
    }
    binary(
        &left.coefficient * &right.coefficient,
        1.into(),
        left.exponent + right.exponent,
    )
}

pub fn divide(left: &Binary, right: &Binary) -> Binary {
    if left.coefficient.is_zero() || right.exponent == INFINITY {
        return Binary {
            coefficient: 0.into(),
            exponent: 0,
            negative_zero: left.negative() != right.negative(),
        };
    }
    binary(
        left.coefficient.clone(),
        right.coefficient.clone(),
        left.exponent - right.exponent,
    )
}

impl Binary {
    pub fn negative(&self) -> bool {
        self.coefficient.is_negative() || self.negative_zero
    }

    pub fn absolute(&self) -> Self {
        Self {
            coefficient: self.coefficient.abs(),
            exponent: self.exponent,
            negative_zero: false,
        }
    }

    pub fn integer(&self) -> BigInt {
        let magnitude = self.coefficient.abs();
        let result = if self.exponent >= 0 {
            magnitude << self.exponent as usize
        } else {
            magnitude >> (-self.exponent) as usize
        };
        if self.coefficient.is_negative() {
            -result
        } else {
            result
        }
    }

    pub fn decimal_exponent(&self) -> i32 {
        if self.coefficient.is_zero() {
            return 0;
        }
        let mut numerator = self.coefficient.abs();
        let mut denominator = BigInt::from(1);
        if self.exponent >= 0 {
            numerator <<= self.exponent as usize;
        } else {
            denominator <<= (-self.exponent) as usize;
        }
        let mut exponent =
            numerator.to_string().len() as i32 - denominator.to_string().len() as i32;
        if if exponent >= 0 {
            numerator < &denominator * BigInt::from(10).pow(exponent as u32)
        } else {
            numerator * BigInt::from(10).pow((-exponent) as u32) < denominator
        } {
            exponent -= 1;
        }
        exponent
    }
}

pub fn negate(value: &Binary) -> Binary {
    Binary {
        coefficient: -&value.coefficient,
        exponent: value.exponent,
        negative_zero: value.coefficient.is_zero() && !value.negative_zero,
    }
}

pub fn compare(left: &Binary, right: &Binary) -> Ordering {
    let lc = &left.coefficient;
    let rc = &right.coefficient;
    if lc.is_zero() && rc.is_zero() {
        return Ordering::Equal;
    }
    if lc <= &BigInt::zero() && rc >= &BigInt::zero() {
        return Ordering::Less;
    }
    if lc >= &BigInt::zero() && rc <= &BigInt::zero() {
        return Ordering::Greater;
    }
    let difference = left.exponent - right.exponent;
    if difference == 0 {
        return lc.cmp(rc);
    }
    if difference > 0 {
        if difference > 128 {
            return lc.cmp(&BigInt::zero());
        }
        (lc << difference as usize).cmp(rc)
    } else {
        if difference < -128 {
            return BigInt::zero().cmp(rc);
        }
        lc.cmp(&(rc << (-difference) as usize))
    }
}

pub fn power(base: u32, exponent: usize) -> Binary {
    let mut result = binary(1.into(), 1.into(), 0);
    if base == 10 && exponent > 4933 {
        result.exponent = INFINITY;
        return result;
    }
    let factor = binary(base.into(), 1.into(), 0);
    for _ in 0..exponent {
        result = multiply(&result, &factor);
        if result.exponent == INFINITY {
            break;
        }
    }
    result
}

pub fn round(value: &Binary, method: Rounding) -> Binary {
    let (high, low) = if value.exponent < -1 {
        (binary(0.into(), 1.into(), 0), value.clone())
    } else {
        let maximum = binary(i64::MAX.into(), 1.into(), 0);
        let multiple = divide(value, &maximum).integer();
        let high = multiply(&maximum, &binary(multiple, 1.into(), 0));
        let low = add(value, &negate(&high));
        (high, low)
    };
    let mut rounded = low.integer();
    if matches!(method, Rounding::Nearest) {
        rounded = add(
            &low,
            &binary(
                if low.coefficient.is_negative() {
                    (-1).into()
                } else {
                    1.into()
                },
                2.into(),
                0,
            ),
        )
        .integer();
    } else if compare(&low, &binary(rounded.clone(), 1.into(), 0)) != Ordering::Equal {
        match method {
            Rounding::FromZero => rounded += if low.coefficient.is_negative() { -1 } else { 1 },
            Rounding::Up if low.coefficient.is_positive() => rounded += 1,
            Rounding::Down if low.coefficient.is_negative() => rounded -= 1,
            _ => {}
        }
    }
    add(&high, &binary(rounded, 1.into(), 0))
}

pub fn decimal_rounded(value: &Binary, precision: i32) -> BigInt {
    let mut numerator = value.coefficient.abs();
    let mut denominator = BigInt::from(1);
    if precision >= 0 {
        numerator *= BigInt::from(10).pow(precision as u32);
    } else {
        denominator *= BigInt::from(10).pow((-precision) as u32);
    }
    if value.exponent >= 0 {
        numerator <<= value.exponent as usize;
    } else {
        denominator <<= (-value.exponent) as usize;
    }
    quotient_even(numerator, denominator)
}

pub fn fixed(value: &Binary, precision: usize, grouped: bool) -> String {
    let digits = decimal_rounded(value, precision as i32).to_string();
    let digits = format!("{:0>width$}", digits, width = precision + 1);
    let split = digits.len() - precision;
    let mut output = String::new();
    if value.negative() {
        output.push('-');
    }
    for (index, digit) in digits[..split].chars().enumerate() {
        if grouped && index != 0 && (split - index).is_multiple_of(3) {
            output.push(',');
        }
        output.push(digit);
    }
    if precision != 0 {
        output.push('.');
        output.push_str(&digits[split..]);
    }
    output
}

pub fn general(value: &Binary, uppercase: bool) -> String {
    if value.coefficient.is_zero() {
        return if value.negative_zero { "-0" } else { "0" }.into();
    }
    let magnitude = value.absolute();
    let mut exponent = value.decimal_exponent();
    let mut significant = decimal_rounded(&magnitude, 5 - exponent).to_string();
    if significant.len() > 6 {
        exponent += 1;
        significant = decimal_rounded(&magnitude, 5 - exponent).to_string();
    }
    let text = if !(-4..6).contains(&exponent) {
        let digits = format!("{}.{}", &significant[..1], &significant[1..]);
        format!(
            "{}{}{:+03}",
            digits.trim_end_matches('0').trim_end_matches('.'),
            if uppercase { 'E' } else { 'e' },
            exponent
        )
    } else {
        let text = fixed(&magnitude, (5 - exponent).max(0) as usize, false);
        if text.contains('.') {
            text.trim_end_matches('0').trim_end_matches('.').to_owned()
        } else {
            text
        }
    };
    if value.negative() {
        format!("-{text}")
    } else {
        text
    }
}
