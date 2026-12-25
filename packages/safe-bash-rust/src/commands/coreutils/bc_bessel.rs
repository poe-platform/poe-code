use super::{BcEnv, BcVal, apply_bc_binop};

pub(super) fn bessel(order: &BcVal, x: &BcVal, scale: usize) -> BcVal {
    let mut math = BcEnv::default();
    let one = BcVal::from_i64(1);
    let n = apply_bc_binop(order, &one, "/", &mut math).val as i32;
    let magnitude = i64::from(n.unsigned_abs());
    if !x.is_truthy() && n != 0 {
        return BcVal {
            scale,
            ..BcVal::default()
        };
    }
    let mut factorial = one.clone();
    for i in 2..=magnitude {
        factorial = apply_bc_binop(&factorial, &BcVal::from_i64(i), "*", &mut math);
    }

    // J_n(x) = (x/2)^n/n! * sum_k (-x*x/4)^k / (k!*(n+1)*...*(n+k)).
    // Match bc's intermediate decimal scales as well as its final truncation.
    math.scale = scale + scale / 2;
    let exponent = BcVal::from_i64(magnitude);
    let power = apply_bc_binop(x, &exponent, "^", &mut math);
    let divisor = apply_bc_binop(&BcVal::from_i64(2), &exponent, "^", &mut math);
    let factor = apply_bc_binop(&power, &divisor, "/", &mut math);
    let factor = apply_bc_binop(&factor, &factorial, "/", &mut math);
    let square = apply_bc_binop(x, x, "*", &mut math);
    let square = apply_bc_binop(&square, &BcVal::from_i64(-4), "/", &mut math);
    math.scale += factor
        .coefficient
        .as_ref()
        .map_or(0, |digits| digits.len().saturating_sub(factor.scale));

    let mut term = one.clone();
    let mut sum = one.clone();
    for i in 1i64.. {
        term = apply_bc_binop(&term, &square, "*", &mut math);
        term = apply_bc_binop(&term, &BcVal::from_i64(i), "/", &mut math);
        term = apply_bc_binop(&term, &BcVal::from_i64(magnitude + i), "/", &mut math);
        if !term.is_truthy() {
            break;
        }
        sum = apply_bc_binop(&sum, &term, "+", &mut math);
    }
    math.scale = scale;
    let result = apply_bc_binop(&factor, &sum, "*", &mut math);
    // J_{-n}(x) = (-1)^n J_n(x).
    let sign = BcVal::from_i64(if n < 0 && magnitude % 2 == 1 { -1 } else { 1 });
    apply_bc_binop(&result, &sign, "/", &mut math)
}
