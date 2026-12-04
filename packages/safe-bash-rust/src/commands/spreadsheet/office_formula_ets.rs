// Seasonality detection and timeline preparation adapted from LibreOffice
// sc/source/core/tool/interpr8.cxx at d074a941cc9581f5ca073c04fe5ea5f992e6f95d.
// MPL-2.0; see LICENSE.LibreOffice and ETS-NOTICE.md.
use super::{
    Calculation, Coord, Expr, Value, date_difference, matrix_functions::shape, regression::sum,
    statistics::student::numeric,
};

#[path = "office_formula_ets_fit.rs"]
mod fit;

struct Series {
    values: Vec<f64>,
    scale: f64,
    last: f64,
    step: f64,
    month: Option<(u32, bool)>,
}

// Adjacent forecast cells usually share one history. Retain only the last
// fitted history; exact input comparison also handles iterative calculations
// and data-table substitutions without a separate invalidation mechanism.
pub(super) struct Cached {
    input: Vec<(f64, f64)>,
    options: (usize, bool, u8),
    result: Result<(Series, usize, Option<fit::Fit>), &'static str>,
}

impl Series {
    fn horizon(&self, mut target: f64, date1904: bool) -> Result<f64, &'static str> {
        if let Some((day, ends)) = self.month {
            let max = if date1904 { 2_957_003. } else { 2_958_465. };
            if !(1. ..max + 1.).contains(&target) {
                return Err("#NUM!");
            }
            let (y, m, d) = date_difference::calendar(target.floor() as i64, date1904);
            let days = date_difference::days_in_month(y, m, date1904);
            let anchor = if ends { days } else { day.min(days) };
            target = (y * 12 + i64::from(m)) as f64
                + (f64::from(d) - f64::from(anchor) + target.fract()) / f64::from(days);
        }
        let horizon = (target - self.last) / self.step;
        if !horizon.is_finite() || horizon < 0. {
            Err("#NUM!")
        } else {
            Ok(horizon)
        }
    }
}

// Normalize before aggregating: only relative deviations affect the detected
// period, and subtracting two otherwise valid observations can overflow.
fn prepare(
    mut pairs: Vec<(f64, f64)>,
    completion: bool,
    aggregation: u8,
    date1904: bool,
    work: &mut usize,
) -> Option<Result<Series, &'static str>> {
    let count = pairs.len();
    if count < 2 {
        return Some(Err("#NUM!"));
    }
    *work = work.checked_sub(count.checked_mul(64 + 2 * (count.ilog2() as usize + 1))?)?;
    let scale = pairs.iter().map(|p| p.1.abs()).fold(0_f64, f64::max);
    // A power-of-two scale preserves exact differences in integer trends.
    let scale = if scale == 0. {
        1.
    } else {
        f64::from_bits(scale.to_bits() & 0x7ff0_0000_0000_0000).max(f64::MIN_POSITIVE)
    };
    if scale != 1. {
        for p in &mut pairs {
            p.1 /= scale;
        }
    }
    pairs.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
    // Calendar months have unequal day lengths. Recognize equal days of month
    // or month ends before measuring gaps; respect Excel's selected epoch.
    let mut month = None;
    let max_date = if date1904 { 2_957_003. } else { 2_958_465. };
    if pairs
        .iter()
        .all(|p| p.0.fract() == 0. && (1. ..=max_date).contains(&p.0))
    {
        let first = date_difference::calendar(pairs[0].0 as i64, date1904);
        let same_day = pairs
            .iter()
            .all(|p| date_difference::calendar(p.0 as i64, date1904).2 == first.2);
        let month_ends = pairs.iter().all(|p| {
            let (y, m, d) = date_difference::calendar(p.0 as i64, date1904);
            d == date_difference::days_in_month(y, m, date1904)
        });
        if same_day || month_ends {
            month = Some((first.2, month_ends));
            for p in &mut pairs {
                let (y, m, _) = date_difference::calendar(p.0 as i64, date1904);
                p.0 = (y * 12 + i64::from(m)) as f64;
            }
        }
    }
    let mut unique = Vec::with_capacity(count);
    let mut start = 0;
    while start < count {
        let mut end = start + 1;
        while end < count && pairs[end].0 == pairs[start].0 {
            end += 1;
        }
        let group = &mut pairs[start..end];
        let y = match aggregation {
            0 | 1 => sum(group.iter().map(|p| p.1)) / group.len() as f64,
            2 | 3 => group.len() as f64,
            4 => group.iter().map(|p| p.1).fold(f64::NEG_INFINITY, f64::max),
            5 => {
                group.sort_unstable_by(|a, b| a.1.total_cmp(&b.1));
                let mid = group.len() / 2;
                if group.len() % 2 == 0 {
                    (group[mid - 1].1 + group[mid].1) / 2.
                } else {
                    group[mid].1
                }
            }
            6 => group.iter().map(|p| p.1).fold(f64::INFINITY, f64::min),
            7 => sum(group.iter().map(|p| p.1)),
            _ => unreachable!(),
        };
        unique.push((group[0].0, y));
        start = end;
    }
    if unique.len() < 2 {
        return Some(Err("#NUM!"));
    }
    let step = unique
        .windows(2)
        .map(|p| p[1].0 - p[0].0)
        .fold(f64::INFINITY, f64::min);
    if !step.is_finite() || step <= 0. {
        return Some(Err("#NUM!"));
    }
    // Validate every interval before allocating missing points. Do not let a
    // large or non-integral timestamp span allocate an unbounded dense range.
    let mut missing = 0usize;
    for p in unique.windows(2) {
        let gap = (p[1].0 - p[0].0) / step;
        if !gap.is_finite() || (gap - gap.round()).abs() > 1e-8 || gap > unique.len() as f64 + 1. {
            return Some(Err("#NUM!"));
        }
        missing = missing.checked_add(gap.round() as usize - 1)?;
    }
    let n = unique.len().checked_add(missing)?;
    // The 30% allowance is a share of the complete timeline. Repeated
    // observations at one timestamp cannot increase the available slots.
    if missing.checked_mul(10)? > n.checked_mul(3)? {
        return Some(Err("#NUM!"));
    }
    *work = work.checked_sub(n.checked_mul(8)?)?;
    let mut values = Vec::with_capacity(n);
    values.push(unique[0].1);
    for p in unique.windows(2) {
        let gap = ((p[1].0 - p[0].0) / step).round() as usize;
        values.extend((1..gap).map(|i| {
            if completion {
                let fraction = i as f64 / gap as f64;
                (1. - fraction) * p[0].1 + fraction * p[1].1
            } else {
                0.
            }
        }));
        values.push(p[1].1);
    }
    Some(Ok(Series {
        values,
        scale: if matches!(aggregation, 2 | 3) {
            1.
        } else {
            scale
        },
        last: unique.last()?.0,
        step,
        month,
    }))
}

fn period(values: &[f64], work: &mut usize) -> Option<usize> {
    let n = values.len();
    // CalcPeriodLen: compare successive changes across candidate periods,
    // using complete recent cycles. Prefer the shortest equally good period.
    let mut best = 1;
    let mut best_error = f64::INFINITY;
    for length in (1..=n / 2).rev() {
        let cycles = n / length;
        let start = n - cycles * length + 1;
        let comparisons = n - length - start;
        if comparisons == 0 {
            continue;
        }
        *work = work.checked_sub(comparisons.checked_mul(16)?)?;
        let error = sum((start..n - length).map(|i| {
            let difference =
                ((values[i] - values[i - 1]) - (values[i + length] - values[i + length - 1])).abs();
            // Decimal trends have binary rounding noise. Bound it by the
            // magnitudes of the four observations, rather than a fixed epsilon
            // that would erase a real cycle in a small-valued series.
            let roundoff = f64::EPSILON
                * (values[i].abs()
                    + values[i - 1].abs()
                    + values[i + length].abs()
                    + values[i + length - 1].abs());
            if difference <= roundoff {
                0.
            } else {
                difference
            }
        })) / comparisons as f64;
        if error <= best_error {
            best = length;
            best_error = error;
        }
    }
    Some(best)
}

impl Calculation<'_> {
    pub(super) fn ets_forecast(
        &mut self,
        name: &str,
        args: &[Expr],
        pos: Coord,
        depth: usize,
    ) -> Option<Value> {
        let stat = matches!(name, "FORECAST.ETS.STAT" | "FORECAST.ETS.STAT.ADD");
        let interval = matches!(name, "FORECAST.ETS.CONFINT" | "FORECAST.ETS.PI.ADD");
        if !(3..=if interval { 7 } else { 6 }).contains(&args.len()) {
            return Some(Value::Error("#ERROR!"));
        }
        let data = self.ets_pairs(if stat { &args[..2] } else { &args[1..3] }, pos, depth)?;
        let parameters: &[(usize, f64)] = if stat {
            &[(2, 0.), (3, 1.), (4, 1.), (5, 1.)]
        } else if interval {
            &[(0, 0.), (3, 0.95), (4, 1.), (5, 1.), (6, 1.)]
        } else {
            &[(0, 0.), (3, 1.), (4, 1.), (5, 1.)]
        };
        let mut arrays = Vec::with_capacity(parameters.len());
        for &(index, default) in parameters {
            let mut value = if let Some(arg) = args.get(index) {
                let mut value = self.eval(arg, pos, depth + 1, true)?;
                if !self.array && !matches!(value, Value::Matrix(..)) {
                    value = self.implicit_invalid_range(arg, value, pos)?;
                    value = self.scalar(value, pos, depth + 1)?;
                }
                value
            } else {
                Value::Number(default)
            };
            if matches!(value, Value::Omitted) {
                value = Value::Number(default);
            }
            arrays.push(self.matrix(value, depth + 1)?);
        }
        let rows = arrays.iter().map(|a| a.len()).max()?;
        let columns = arrays.iter().map(|a| a.first().map_or(0, Vec::len)).max()?;
        self.work = self.work.checked_sub(
            rows.checked_mul(columns)?
                .checked_mul(std::mem::size_of::<Value>() + 64)?,
        )?;
        let mut result = Vec::with_capacity(rows);
        for r in 0..rows {
            let mut row = Vec::with_capacity(columns);
            for c in 0..columns {
                self.tick(depth)?;
                let value = (|| {
                    let mut numbers = [0.; 5];
                    for (i, array) in arrays.iter().enumerate() {
                        let value = array
                            .get(if array.len() == 1 { 0 } else { r })
                            .and_then(|row| row.get(if row.len() == 1 { 0 } else { c }))
                            .unwrap_or(&Value::Error("#N/A"));
                        self.charge_value(value)?;
                        numbers[i] = if matches!(value, Value::Omitted) {
                            parameters[i].1
                        } else {
                            match numeric(value, self.book.date1904, true) {
                                Ok(n) => n,
                                Err(e) => return Some(Value::Error(e)),
                            }
                        };
                    }
                    let option = if interval { 2 } else { 1 };
                    let season = numbers[option].trunc();
                    let completion = numbers[option + 1].trunc();
                    let aggregation = numbers[option + 2].trunc();
                    if !(0. ..=8760.).contains(&season)
                        || !(0. ..=1.).contains(&completion)
                        || !(0. ..=7.).contains(&aggregation)
                        || (stat && !(1. ..=8.).contains(&numbers[0].trunc()))
                        || (interval && !(numbers[1] > 0. && numbers[1] < 1.))
                    {
                        return Some(Value::Error("#NUM!"));
                    }
                    let pairs = match &data {
                        Ok(p) => p,
                        Err(e) => return Some(Value::Error(e)),
                    };
                    let key = (season as usize, completion != 0., aggregation as u8);
                    self.work = self.work.checked_sub(pairs.len().checked_mul(2)?)?;
                    if self
                        .ets_cache
                        .as_ref()
                        .is_none_or(|cache| cache.options != key || cache.input != *pairs)
                    {
                        self.work = self.work.checked_sub(pairs.len().checked_mul(16)?)?;
                        let prepared = match prepare(
                            pairs.clone(),
                            key.1,
                            key.2,
                            self.book.date1904,
                            &mut self.work,
                        )? {
                            Ok(series) => {
                                let m = if key.0 == 1 {
                                    period(&series.values, &mut self.work)?
                                } else {
                                    key.0
                                };
                                Ok((series, m, None))
                            }
                            Err(e) => Err(e),
                        };
                        self.work = self.work.checked_sub(pairs.len().checked_mul(16)?)?;
                        self.ets_cache = Some(Cached {
                            input: pairs.clone(),
                            options: key,
                            result: prepared,
                        });
                    }
                    let (series, m, model) = match &mut self.ets_cache.as_mut()?.result {
                        Ok(v) => v,
                        Err(e) => return Some(Value::Error(e)),
                    };
                    if stat && numbers[0].trunc() == 8. {
                        return Some(Value::Number(series.step));
                    }
                    let horizon = if stat {
                        0.
                    } else {
                        match series.horizon(numbers[0], self.book.date1904) {
                            Ok(h) => h,
                            Err(e) => return Some(Value::Error(e)),
                        }
                    };
                    if model.is_none() {
                        *model = Some(fit::fit(&series.values, *m, &mut self.work)?);
                    }
                    let model = model.as_ref()?;
                    let answer = if stat {
                        match numbers[0].trunc() as u8 {
                            1 => model.alpha,
                            2 => model.beta,
                            3 => {
                                if model.gamma == 0. {
                                    f64::EPSILON
                                } else {
                                    model.gamma
                                }
                            }
                            4 => model.accuracy[0],
                            5 => model.accuracy[1],
                            6 => model.accuracy[2] * series.scale,
                            7 => model.accuracy[3] * series.scale,
                            _ => unreachable!(),
                        }
                    } else if interval {
                        // Use the lower tail so a confidence close to one does
                        // not round (1+confidence)/2 to an invalid probability.
                        let quantile = super::statistics::calculate(
                            "NORM.S.INV",
                            &[&Value::Number((1. - numbers[1]) / 2.)],
                            self.book.date1904,
                            true,
                            &mut self.work,
                        )?;
                        let Value::Number(z) = quantile else {
                            return Some(quantile);
                        };
                        -z * model.forecast_sd(horizon) * series.scale
                    } else {
                        model.forecast(horizon) * series.scale
                    };
                    Some(Value::number(answer))
                })()?;
                row.push(value);
            }
            result.push(row);
        }
        self.result_format = None;
        if rows == 1 && columns == 1 {
            result.pop()?.pop()
        } else {
            Some(Value::Matrix(result, Default::default()))
        }
    }

    pub(super) fn ets_seasonality(
        &mut self,
        args: &[Expr],
        pos: Coord,
        depth: usize,
    ) -> Option<Value> {
        if !(2..=4).contains(&args.len()) {
            return Some(Value::Error("#ERROR!"));
        }
        let mut options = [1u8, 1];
        for (i, arg) in args.iter().skip(2).enumerate() {
            let value = self.eval(arg, pos, depth + 1, true)?;
            if matches!(value, Value::Omitted) {
                continue;
            }
            let value = self.scalar(value, pos, depth + 1)?;
            self.charge_value(&value)?;
            let number = match numeric(&value, self.book.date1904, true) {
                Ok(n) => n,
                Err(e) => return Some(Value::Error(e)),
            };
            let number = number.trunc();
            if !number.is_finite() || !(0. ..=if i == 0 { 1. } else { 7. }).contains(&number) {
                return Some(Value::Error("#NUM!"));
            }
            options[i] = number as u8;
        }
        let pairs = match self.ets_pairs(args, pos, depth)? {
            Ok(pairs) => pairs,
            Err(error) => return Some(Value::Error(error)),
        };
        self.result_format = None;
        Some(
            match prepare(
                pairs,
                options[0] != 0,
                options[1],
                self.book.date1904,
                &mut self.work,
            )? {
                Ok(series) => Value::Number(period(&series.values, &mut self.work)? as f64),
                Err(e) => Value::Error(e),
            },
        )
    }
    fn ets_pairs(
        &mut self,
        args: &[Expr],
        pos: Coord,
        depth: usize,
    ) -> Option<Result<Vec<(f64, f64)>, &'static str>> {
        let (ys, ty) = self.matrix_source(&args[0], pos, depth + 1)?;
        let (xs, tx) = self.matrix_source(&args[1], pos, depth + 1)?;
        let ys_shape = match shape(&ys, ty) {
            Ok(s) => s,
            Err(e) => return Some(Err(e)),
        };
        let xs_shape = match shape(&xs, tx) {
            Ok(s) => s,
            Err(e) => return Some(Err(e)),
        };
        let n = ys_shape.0.checked_mul(ys_shape.1)?;
        if n != xs_shape.0.checked_mul(xs_shape.1)? {
            return Some(Err("#N/A"));
        }
        let ys = match self.paired_entries(ys, ty, depth + 1)? {
            Ok(v) => v,
            Err(e) => return Some(Err(e)),
        };
        let xs = match self.paired_entries(xs, tx, depth + 1)? {
            Ok(v) => v,
            Err(e) => return Some(Err(e)),
        };
        for values in [&ys, &xs] {
            for value in values.values() {
                self.tick(depth)?;
                if let Err(e) = value {
                    return Some(Err(e));
                }
            }
        }
        // Nonnumeric cells are not independent compressed series: they must
        // never move a later observation onto the wrong timestamp.
        if ys.len() != n || xs.len() != n {
            return Some(Err("#VALUE!"));
        }
        self.work = self.work.checked_sub(n.checked_mul(16)?)?;
        let pairs = ys
            .into_iter()
            .zip(xs)
            .map(|((_, y), (_, x))| (x.unwrap(), y.unwrap()))
            .collect();
        Some(Ok(pairs))
    }
}
