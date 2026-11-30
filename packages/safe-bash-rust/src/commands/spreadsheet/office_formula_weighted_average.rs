// Copyright 2023-present DreamNum Co., Ltd. Licensed under Apache-2.0.
// Pairing and error precedence adapted from Univer 4767b3b statistical/average-weighted
// (LICENSE.Univer). Reuse sparse inputs; scale weights before summing products.
use super::{
    Calculation, Coord, Expr, Value,
    matrix_functions::shape,
    regression::{scaled, sum},
};

impl Calculation<'_> {
    pub(super) fn weighted_average(
        &mut self,
        args: &[Expr],
        pos: Coord,
        depth: usize,
    ) -> Option<Value> {
        if !(2..=254).contains(&args.len()) {
            return Some(Value::Error("#ERROR!"));
        }
        let mut structure_error = (!args.len().is_multiple_of(2)).then_some("#N/A");
        let mut invalid_pair = false;
        let mut pairs = Vec::new();
        let mut maximum_weight = 0_f64;
        for pair in args.chunks(2) {
            let (values, transposed) = self.matrix_source(&pair[0], pos, depth + 1)?;
            let dimensions = shape(&values, transposed);
            let values = match self.paired_entries(values, transposed, depth + 1)? {
                Ok(values) => values,
                Err(e) => return Some(Value::Error(e)),
            };
            self.work = self.work.checked_sub(values.len())?;
            if let Some(e) = values.values().find_map(|v| v.as_ref().err()) {
                return Some(Value::Error(e));
            }
            let Some(weight) = pair.get(1) else { continue };
            let (weights, transposed) = self.matrix_source(weight, pos, depth + 1)?;
            let weight_dimensions = shape(&weights, transposed);
            let weights = match self.paired_entries(weights, transposed, depth + 1)? {
                Ok(weights) => weights,
                Err(e) => return Some(Value::Error(e)),
            };
            self.work = self.work.checked_sub(weights.len())?;
            if let Some(e) = weights.values().find_map(|v| v.as_ref().err()) {
                return Some(Value::Error(e));
            }
            // Cell errors outrank shape, pairing and weight errors, even in a
            // later argument. Continue reading arguments after a domain error.
            if dimensions != weight_dimensions {
                structure_error = Some("#VALUE!");
            }
            if structure_error.is_some() || invalid_pair {
                continue;
            }
            if values.len() != weights.len() {
                invalid_pair = true;
                continue;
            }
            for (index, value) in values {
                self.tick(depth)?;
                match (value, weights.get(&index)) {
                    (Ok(value), Some(Ok(weight))) if *weight >= 0. => {
                        if *weight > 0. {
                            self.work = self.work.checked_sub(32)?;
                            pairs.push((value, *weight));
                            maximum_weight = maximum_weight.max(*weight);
                        }
                    }
                    _ => {
                        invalid_pair = true;
                        break;
                    }
                }
            }
        }
        if let Some(e) = structure_error.or(invalid_pair.then_some("#VALUE!")) {
            return Some(Value::Error(e));
        }
        if maximum_weight == 0. {
            return Some(Value::Error("#DIV/0!"));
        }
        self.work = self.work.checked_sub(pairs.len().checked_mul(64)?)?;
        self.result_format = None;
        let minimum = pairs.iter().map(|p| p.0).fold(f64::INFINITY, f64::min);
        let maximum = pairs.iter().map(|p| p.0).fold(f64::NEG_INFINITY, f64::max);
        if minimum == maximum {
            return Some(Value::Number(minimum));
        }
        let scale = minimum.abs().max(maximum.abs());
        // Scale subnormal values up before multiplication to retain their bits.
        let scale = if scale < f64::MIN_POSITIVE { scale } else { 1. };
        let weights = sum(pairs.iter().map(|(_, w)| w / maximum_weight));
        let term = |&(value, weight): &(f64, f64)| {
            let value = value / scale;
            let ratio = weight / maximum_weight;
            if ratio.is_normal() {
                value * ratio
            } else {
                scaled(value, weight, maximum_weight)
            }
        };
        let total = sum(pairs.iter().map(term));
        // Divide before summing only if the intermediate total overflows.
        // Otherwise retain tiny terms that premature division would underflow.
        let average = if total.is_finite() {
            total / weights
        } else {
            let mean = sum(pairs.iter().map(|p| term(p) / weights));
            if mean.is_finite() {
                mean
            } else {
                // Leave headroom for rounding when the finite mean is near MAX.
                sum(pairs.iter().map(|p| term(p) / weights / 2.)) * 2.
            }
        };
        Some(Value::number((average * scale).clamp(minimum, maximum)))
    }
}
