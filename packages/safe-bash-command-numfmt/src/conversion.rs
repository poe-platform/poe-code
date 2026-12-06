use crate::{
    Binary, Rounding, add, binary, compare, divide, fixed, multiply, negate, power, round,
};
use num_traits::Zero;
use std::cmp::Ordering;

pub fn decimal(integral: &[u8], fraction: &[u8], precision: usize, negative: bool) -> Binary {
    let integer = |digits: &[u8]| {
        let mut value = binary(0.into(), 1.into(), 0);
        let ten = binary(10.into(), 1.into(), 0);
        for &digit in digits {
            value = add(
                &multiply(&value, &ten),
                &binary((digit - b'0').into(), 1.into(), 0),
            );
        }
        value
    };
    let main = integer(integral);
    let part = divide(&integer(fraction), &power(10, precision));
    if negative {
        add(&negate(&main), &negate(&part))
    } else {
        add(&main, &part)
    }
}

#[derive(Debug)]
pub struct Rendered {
    pub text: String,
    pub value: Binary,
    pub scaled: Binary,
    pub scaled_power: usize,
    pub power: usize,
}

#[derive(Debug)]
pub enum RenderError {
    Precision,
    Magnitude,
    Preparation {
        printed: String,
        scaled: String,
        power: usize,
        scaled_power: usize,
    },
}

pub fn render(
    value: &Binary,
    precision: Option<u64>,
    input_precision: usize,
    base: Option<u32>,
    rounding: Rounding,
    grouped: bool,
) -> Result<Rendered, RenderError> {
    let ten = binary(10.into(), 1.into(), 0);
    let mut reduced = value.absolute();
    let mut decimal_power = 0;
    while compare(&reduced, &ten) != Ordering::Less {
        reduced = divide(&reduced, &ten);
        decimal_power += 1;
    }
    let requested = precision.unwrap_or(input_precision as u64);
    if base.is_none() && (decimal_power > 18 || requested > 18 - decimal_power) {
        return Err(RenderError::Precision);
    }
    if decimal_power > 32 {
        return Err(RenderError::Magnitude);
    }
    let mut printed = value.clone();
    let mut unit_power = 0;
    let scaled;
    let scaled_power;
    let output_precision;
    if let Some(base) = base {
        let base = binary(base.into(), 1.into(), 0);
        while compare(&printed.absolute(), &base) != Ordering::Less {
            printed = divide(&printed, &base);
            unit_power += 1;
        }
        scaled = printed.clone();
        scaled_power = unit_power;
        let adjustment = precision.map_or_else(
            || usize::from(compare(&printed.absolute(), &ten) == Ordering::Less),
            |p| p.min(unit_power as u64 * 3) as usize,
        );
        let factor = power(10, adjustment);
        printed = divide(&round(&multiply(&printed, &factor), rounding), &factor);
        if compare(&printed.absolute(), &base) != Ordering::Less {
            printed = divide(&printed, &base);
            unit_power += 1;
        }
        output_precision = precision.map_or_else(
            || {
                usize::from(
                    !printed.coefficient.is_zero()
                        && compare(&printed.absolute(), &ten) == Ordering::Less
                        && unit_power > 0,
                )
            },
            |p| {
                let signed = p as i32;
                if signed < 0 { 6 } else { signed as usize }
            },
        );
        if output_precision > 126 {
            return Err(RenderError::Preparation {
                printed: fixed(&printed, 6, false),
                scaled: fixed(&scaled, 6, false),
                power: unit_power,
                scaled_power,
            });
        }
    } else {
        scaled = printed.clone();
        scaled_power = 0;
        let factor = power(10, requested as usize);
        printed = divide(&round(&multiply(&printed, &factor), rounding), &factor);
        output_precision = requested as usize;
    }
    Ok(Rendered {
        text: fixed(&printed, output_precision, grouped && base.is_none()),
        value: printed,
        scaled,
        scaled_power,
        power: unit_power,
    })
}
