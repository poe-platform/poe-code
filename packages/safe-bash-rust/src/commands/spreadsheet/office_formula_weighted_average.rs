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
        let weights = sum(pairs.iter().map(|(_, w)| w / maximum_weight));
        let total = sum(pairs.iter().map(|(v, w)| scaled(*v, *w, maximum_weight)));
        // Divide before summing only if the intermediate total overflows.
        // Otherwise retain tiny terms that premature division would underflow.
        let average = if total.is_finite() {
            total / weights
        } else {
            sum(pairs
                .iter()
                .map(|(v, w)| scaled(*v, *w, maximum_weight) / weights))
        };
        self.result_format = None;
        Some(Value::number(average))
    }
}
