// Seasonality detection and timeline preparation adapted from LibreOffice
// sc/source/core/tool/interpr8.cxx at d074a941cc9581f5ca073c04fe5ea5f992e6f95d.
// MPL-2.0; see LICENSE.LibreOffice and ETS-NOTICE.md.
use super::{
    Calculation, Coord, Expr, Value, date_difference, matrix_functions::shape, regression::sum,
    statistics::student::numeric,
};

// Normalize before aggregating: only relative deviations affect the detected
// period, and subtracting two otherwise valid observations can overflow.
fn period(
    mut pairs: Vec<(f64, f64)>,
    completion: bool,
    aggregation: u8,
    date1904: bool,
    work: &mut usize,
) -> Option<Result<usize, &'static str>> {
    let count = pairs.len();
    if count < 2 {
        return Some(Err("#NUM!"));
    }
    *work = work.checked_sub(count.checked_mul(64 + 2 * (count.ilog2() as usize + 1))?)?;
    let scale = pairs.iter().map(|p| p.1.abs()).fold(0_f64, f64::max);
    if scale != 0. {
        // A power-of-two scale preserves exact differences in integer trends.
        let scale = f64::from_bits(scale.to_bits() & 0x7ff0_0000_0000_0000).max(f64::MIN_POSITIVE);
        for p in &mut pairs {
            p.1 /= scale;
        }
    }
    pairs.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
    // Calendar months have unequal day lengths. Recognize equal days of month
    // or month ends before measuring gaps; respect Excel's selected epoch.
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
        let fill = if completion {
            (p[0].1 + p[1].1) / 2.
        } else {
            0.
        };
        values.extend(std::iter::repeat_n(fill, gap - 1));
        values.push(p[1].1);
    }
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
    Some(Ok(best))
}

impl Calculation<'_> {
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
        let (ys, ty) = self.matrix_source(&args[0], pos, depth + 1)?;
        let (xs, tx) = self.matrix_source(&args[1], pos, depth + 1)?;
        let ys_shape = match shape(&ys, ty) {
            Ok(s) => s,
            Err(e) => return Some(Value::Error(e)),
        };
        let xs_shape = match shape(&xs, tx) {
            Ok(s) => s,
            Err(e) => return Some(Value::Error(e)),
        };
        let n = ys_shape.0.checked_mul(ys_shape.1)?;
        if n != xs_shape.0.checked_mul(xs_shape.1)? {
            return Some(Value::Error("#N/A"));
        }
        let ys = match self.paired_entries(ys, ty, depth + 1)? {
            Ok(v) => v,
            Err(e) => return Some(Value::Error(e)),
        };
        let xs = match self.paired_entries(xs, tx, depth + 1)? {
            Ok(v) => v,
            Err(e) => return Some(Value::Error(e)),
        };
        for values in [&ys, &xs] {
            for value in values.values() {
                self.tick(depth)?;
                if let Err(e) = value {
                    return Some(Value::Error(e));
                }
            }
        }
        // Nonnumeric cells are not independent compressed series: they must
        // never move a later observation onto the wrong timestamp.
        if ys.len() != n || xs.len() != n {
            return Some(Value::Error("#VALUE!"));
        }
        self.work = self.work.checked_sub(n.checked_mul(16)?)?;
        let pairs = ys
            .into_iter()
            .zip(xs)
            .map(|((_, y), (_, x))| (x.unwrap(), y.unwrap()))
            .collect();
        self.result_format = None;
        Some(
            match period(
                pairs,
                options[0] != 0,
                options[1],
                self.book.date1904,
                &mut self.work,
            )? {
                Ok(n) => Value::Number(n as f64),
                Err(e) => Value::Error(e),
            },
        )
    }
}
