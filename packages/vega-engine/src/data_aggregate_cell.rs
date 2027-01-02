use super::*;

#[derive(Clone, Debug)]
pub(super) struct Measure {
    valid: i64,
    missing: i64,
    sum: f64,
    product: f64,
    mean: f64,
    deviation: f64,
    exponential: f64,
    decay: f64,
    min: R,
    max: R,
    min_dirty: bool,
    max_dirty: bool,
}
impl Default for Measure {
    fn default() -> Self {
        Self {
            valid: 0,
            missing: 0,
            sum: 0.,
            product: 1.,
            mean: 0.,
            deviation: 0.,
            exponential: 0.,
            decay: f64::NAN,
            min: R::Undefined,
            max: R::Undefined,
            min_dirty: false,
            max_dirty: false,
        }
    }
}
#[derive(Clone, Debug)]
pub(crate) struct Cell {
    pub tuple: R,
    pub count: i64,
    measures: Vec<Measure>,
    pub store: Option<R>,
    removed: Vec<u64>,
}
impl Cell {
    pub fn new(tuple: R, decays: &[f64], store: bool) -> Self {
        Self {
            tuple,
            count: 0,
            measures: decays
                .iter()
                .map(|&decay| Measure {
                    decay,
                    ..Default::default()
                })
                .collect(),
            store: store.then(|| R::array(vec![])),
            removed: vec![],
        }
    }
    pub fn apply(
        &mut self,
        values: &[R],
        row: Option<&R>,
        tuple_id: u64,
        adding: bool,
        budget: &mut Budget,
    ) -> Result<()> {
        budget.charge(values.len() + 1)?;
        self.count += if adding { 1 } else { -1 };
        if let Some(store) = &mut self.store {
            if adding {
                let len = store.as_array().unwrap().len();
                budget.items(len + 1)?;
                store.set_field(
                    &len.to_string(),
                    row.ok_or("Aggregate addition requires a live tuple")?
                        .clone(),
                    budget,
                )?;
            } else {
                budget.items(self.removed.len() + 1)?;
                self.removed.push(tuple_id);
            }
        }
        for (measure, value) in self.measures.iter_mut().zip(values) {
            if matches!(value, R::Null | R::Undefined)
                || matches!(value,R::String(s) if s.is_empty())
            {
                measure.missing += if adding { 1 } else { -1 };
                continue;
            }
            if matches!(value,R::Number(n) if n.is_nan()) {
                continue;
            }
            measure.valid += if adding { 1 } else { -1 };
            value.coercion_work(budget)?;
            let n = value.number();
            let delta = n - measure.mean;
            if adding {
                measure.sum += n;
                measure.product *= n;
                measure.mean += delta / measure.valid as f64;
                measure.deviation += delta * (n - measure.mean);
                measure.exponential = measure.exponential * measure.decay + n;
                if matches!(measure.min, R::Undefined) || compare(value, &measure.min).is_lt() {
                    measure.min = value.clone();
                }
                if matches!(measure.max, R::Undefined) || compare(value, &measure.max).is_gt() {
                    measure.max = value.clone();
                }
            } else {
                measure.sum -= n;
                measure.product /= n;
                measure.mean = if measure.valid == 0 {
                    0.
                } else {
                    measure.mean - delta / measure.valid as f64
                };
                measure.deviation -= delta * (n - measure.mean);
                measure.exponential = (measure.exponential
                    - n / measure.decay.powf((measure.valid - 1) as f64))
                    / measure.decay;
                if !matches!(measure.min, R::Undefined) && !compare(value, &measure.min).is_gt() {
                    measure.min_dirty = true;
                }
                if !matches!(measure.max, R::Undefined) && !compare(value, &measure.max).is_lt() {
                    measure.max_dirty = true;
                }
            }
        }
        Ok(())
    }
    pub fn publish(
        &mut self,
        ops: &[String],
        fields: &[Option<String>],
        measure_fields: &[Field],
        outputs: &[String],
        context: &RenderContext,
        budget: &mut Budget,
    ) -> Result<()> {
        if !self.removed.is_empty() {
            let old = self.store.as_ref().unwrap().as_array().unwrap();
            budget.charge(old.len() + self.removed.len())?;
            if self.removed.len() > old.len() {
                return Err("Aggregate tuple store removal exceeds its size".into());
            }
            let mut removed: std::collections::BTreeSet<_> = self.removed.iter().copied().collect();
            let graph = context.graph.borrow();
            let next = old
                .iter()
                .filter(|row| !graph.tuple_id(row).is_some_and(|id| removed.remove(&id)))
                .cloned()
                .collect();
            drop(old);
            self.store = Some(R::array(next));
            self.removed.clear();
        }
        budget.charge(ops.len().saturating_mul(measure_fields.len() + 1))?;
        let mut intervals = BTreeMap::new();
        let rows = self
            .store
            .as_ref()
            .map(|store| -> Result<Vec<R>> {
                let rows = store.as_array().unwrap();
                budget.items(rows.len())?;
                budget.charge(rows.len())?;
                Ok(rows.to_vec())
            })
            .transpose()?
            .unwrap_or_default();
        budget.charge(rows.len())?;
        let indices: Vec<_> = (0..rows.len()).collect();
        for ((op, field), output) in ops.iter().zip(fields).zip(outputs) {
            let result = if op == "count" {
                R::Number(self.count as f64)
            } else {
                let index = measure_fields
                    .iter()
                    .position(|accessor| Some(accessor.name()) == field.as_deref())
                    .unwrap();
                let accessor = &measure_fields[index];
                let measure = &mut self.measures[index];
                let number = |n: f64| {
                    if measure.valid != 0 {
                        R::Number(n)
                    } else {
                        R::Undefined
                    }
                };
                match op.as_str() {
                    "valid" => R::Number(measure.valid as f64),
                    "missing" => R::Number(measure.missing as f64),
                    "sum" => number(measure.sum),
                    "product" => number(measure.product),
                    "mean" | "average" => number(measure.mean),
                    "variance" | "stdev" | "stderr" if measure.valid <= 1 => R::Undefined,
                    "variance" | "variancep" | "stdev" | "stdevp" | "stderr" => {
                        let deviation = if measure.deviation.is_nan() {
                            f64::NAN
                        } else {
                            measure.deviation.max(0.)
                        };
                        let variance =
                            deviation / (measure.valid - i64::from(!op.ends_with('p'))) as f64;
                        number(if op == "stderr" {
                            (variance / measure.valid as f64).sqrt()
                        } else if op.starts_with("stdev") {
                            variance.sqrt()
                        } else {
                            variance
                        })
                    }
                    "exponential" | "exponentialb" => {
                        let weighted = measure.exponential * (1. - measure.decay);
                        number(if op == "exponential" {
                            weighted / (1. - measure.decay.powf(measure.valid as f64))
                        } else {
                            weighted
                        })
                    }
                    "values" => self.store.as_ref().unwrap().clone(),
                    "min" | "max" => {
                        let (extreme, dirty) = if op == "min" {
                            (&mut measure.min, &mut measure.min_dirty)
                        } else {
                            (&mut measure.max, &mut measure.max_dirty)
                        };
                        if *dirty {
                            *extreme = summarize(
                                &rows,
                                &indices,
                                op,
                                rows.iter()
                                    .map(|row| accessor.read(row, context, budget))
                                    .collect::<Result<_>>()?,
                                budget,
                            )?;
                            *dirty = false;
                        }
                        extreme.clone()
                    }
                    "ci0" | "ci1" => {
                        if !intervals.contains_key(field) {
                            intervals.insert(
                                field.clone(),
                                confidence_values(
                                    rows.iter()
                                        .map(|row| accessor.read(row, context, budget))
                                        .collect::<Result<_>>()?,
                                    context,
                                    budget,
                                )?,
                            );
                        }
                        intervals[field][usize::from(op == "ci1")].clone()
                    }
                    _ => summarize(
                        &rows,
                        &indices,
                        op,
                        rows.iter()
                            .map(|row| accessor.read(row, context, budget))
                            .collect::<Result<_>>()?,
                        budget,
                    )?,
                }
            };
            self.tuple.set_field(output, result, budget)?;
        }
        Ok(())
    }
}
