use crate::{
    Budget,
    expression::RuntimeValue as R,
    value::{Value, number, string, text, work as value_work},
};

#[derive(Clone, Debug)]
pub struct Scale {
    pub(crate) generation: u64,
    pub domain: Vec<Value>,
    pub range: Vec<Value>,
    pub kind: String,
    pub bins: Option<Vec<Value>>,
    clamp: bool,
    round: bool,
    exponent: f64,
    pub(crate) base: f64,
    constant: f64,
    padding_inner: f64,
    padding_outer: f64,
    align: f64,
    interpolating: bool,
    scheme_extent: [f64; 2],
    interpolation: String,
    gamma: f64,
    unknown: Option<Value>,
    indices: std::collections::BTreeMap<String, usize>,
}

impl PartialEq for Scale {
    fn eq(&self, other: &Self) -> bool {
        self.generation == other.generation
            && self.domain.len() == other.domain.len()
            && self.range.len() == other.range.len()
            && self
                .domain
                .iter()
                .chain(&self.range)
                .zip(other.domain.iter().chain(&other.range))
                .all(|(left, right)| match (left, right) {
                    (Value::Number(left), Value::Number(right)) => {
                        left == right && left.to_bits() == right.to_bits()
                    }
                    _ => left == right,
                })
            && self.kind == other.kind
            && self.bins == other.bins
            && self.clamp == other.clamp
            && self.round == other.round
            && self.exponent == other.exponent
            && self.base == other.base
            && self.constant == other.constant
            && self.padding_inner == other.padding_inner
            && self.padding_outer == other.padding_outer
            && self.align == other.align
            && self.interpolating == other.interpolating
            && self.scheme_extent == other.scheme_extent
            && self.interpolation == other.interpolation
            && self.gamma == other.gamma
            && self.unknown == other.unknown
            && self.indices == other.indices
    }
}

impl Scale {
    pub fn new(spec: &Value) -> Result<Self, String> {
        let kind = spec
            .get("type")
            .map(text)
            .unwrap_or_else(|| "linear".into());
        if ![
            "linear",
            "log",
            "pow",
            "sqrt",
            "symlog",
            "time",
            "utc",
            "identity",
            "ordinal",
            "bin-ordinal",
            "band",
            "point",
            "quantile",
            "quantize",
            "threshold",
            "sequential",
            "diverging",
        ]
        .contains(&kind.as_str())
        {
            return Err(format!("Unknown scale type: {kind}"));
        }
        let array = |name: &str| match spec.get(name) {
            Some(Value::Array(v)) => Ok(v.clone()),
            None if name == "domain" && kind == "bin-ordinal" => Ok(vec![]),
            None => Ok(vec![Value::Number(0.), Value::Number(1.)]),
            _ => Err(format!("Scale {name} must be resolved to an array")),
        };
        let raw_domain = matches!(spec.get("domainRaw"), Some(Value::Array(_)));
        let mut domain = if let Some(Value::Array(domain)) = spec.get("domainRaw") {
            domain.clone()
        } else {
            array("domain")?
        };
        let mut range = array("range")?;
        let domain_mid = spec
            .get("domainMid")
            .filter(|v| !raw_domain && !matches!(v, Value::Null));
        let domain_len = domain.len() + usize::from(domain_mid.is_some());
        let interpolating = [
            "linear",
            "log",
            "pow",
            "sqrt",
            "symlog",
            "sequential",
            "diverging",
        ]
        .contains(&kind.as_str())
            && (domain_len == 2 || domain_len == 3)
            && (spec.get("scheme").is_some()
                || range.iter().all(|v| matches!(v, Value::String(_))));
        let categorical = ["band", "point", "ordinal"].contains(&kind.as_str());
        let mut indices = std::collections::BTreeMap::new();
        if categorical {
            let mut unique = Vec::new();
            for value in domain {
                let key = mcp_protocol_rust::json::stringify(&value);
                if let std::collections::btree_map::Entry::Vacant(entry) = indices.entry(key) {
                    entry.insert(unique.len());
                    unique.push(value);
                }
            }
            domain = unique;
        } else if kind == "bin-ordinal" {
            domain = domain
                .iter()
                .map(|value| Value::Number(number(value)))
                .collect();
        } else if kind == "quantile" {
            domain.retain(|v| !matches!(v, Value::Null) && number(v).is_finite());
            domain.sort_by(|a, b| number(a).total_cmp(&number(b)));
        } else if (spec.get("zero") == Some(&Value::Bool(true))
            || (spec.get("zero").is_none()
                && ["linear", "pow", "sqrt"].contains(&kind.as_str())
                && !interpolating))
            && !raw_domain
            && domain.len() >= 2
        {
            let a = number(&domain[0]);
            let last = domain.len() - 1;
            let b = number(&domain[last]);
            if a > 0. {
                domain[0] = Value::Number(0.);
            }
            if b < 0. {
                domain[last] = Value::Number(0.);
            }
        }
        if let Some(v) = spec
            .get("domainMin")
            .filter(|v| !raw_domain && !matches!(v, Value::Null))
            && !domain.is_empty()
        {
            domain[0] = v.clone();
        }
        if let Some(v) = spec
            .get("domainMax")
            .filter(|v| !raw_domain && !matches!(v, Value::Null))
            && let Some(last) = domain.last_mut()
        {
            *last = v.clone();
        }
        if let Some(v) = domain_mid
            && !domain.is_empty()
        {
            let last = domain.len() - 1;
            let index = if number(v) > number(&domain[last]) {
                domain.len()
            } else if number(v) < number(&domain[0]) {
                0
            } else {
                last
            };
            domain.insert(index, v.clone());
        }
        if let Some(v) = spec.get("rangeMin")
            && !range.is_empty()
        {
            range[0] = v.clone();
        }
        if let Some(v) = spec.get("rangeMax")
            && let Some(last) = range.last_mut()
        {
            *last = v.clone();
        }
        if range.is_empty() {
            return Err("Scale range is empty".into());
        }
        let mut scheme_extent = match spec.get("schemeExtent") {
            Some(Value::Array(v)) if v.len() == 2 => [number(&v[0]), number(&v[1])],
            _ => [0., 1.],
        };
        if spec.get("reverse") == Some(&Value::Bool(true)) {
            if interpolating && spec.get("scheme").is_some() {
                scheme_extent.swap(0, 1);
            } else {
                range.reverse();
            }
        }
        let num = |name: &str, default: f64| spec.get(name).map(number).unwrap_or(default);
        let padding = num("padding", 0.);
        let named_scheme = matches!(spec.get("scheme"), Some(Value::String(_)));
        let interpolation = if named_scheme {
            "rgb".into()
        } else {
            spec.get("interpolate")
                .map(|value| text(value.get("type").unwrap_or(value)).to_ascii_lowercase())
                .unwrap_or_else(|| if interpolating { "rgb" } else { "value" }.into())
        };
        if spec.get("interpolate").is_some()
            && ![
                "rgb",
                "hsl",
                "hsl-long",
                "lab",
                "hcl",
                "hcl-long",
                "cubehelix",
                "cubehelix-long",
                "number",
            ]
            .contains(&interpolation.as_str())
        {
            return Err(format!("Unsupported scale interpolation: {interpolation}"));
        }
        let gamma = if named_scheme {
            1.
        } else {
            spec.get("interpolate")
                .and_then(|value| value.get("gamma"))
                .filter(|value| !matches!(value, Value::Null))
                .map(number)
                .unwrap_or(1.)
        };
        let bins = match spec.get("bins") {
            Some(Value::Array(values)) => Some(values.clone()),
            Some(_) => return Err("Scale bins must resolve to an array".into()),
            None if kind == "bin-ordinal" => Some(domain.clone()),
            None => None,
        };
        let mut scale = Self {
            generation: 0,
            domain,
            range,
            bins,
            clamp: spec.get("clamp") == Some(&Value::Bool(true)),
            round: spec.get("round") == Some(&Value::Bool(true)),
            exponent: num("exponent", if kind == "sqrt" { 0.5 } else { 1. }),
            base: num("base", 10.),
            constant: num("constant", 1.),
            padding_inner: num("paddingInner", padding).clamp(0., 1.),
            padding_outer: num("paddingOuter", padding).clamp(0., 1.),
            align: num("align", 0.5).clamp(0., 1.),
            interpolating,
            scheme_extent,
            interpolation,
            gamma,
            unknown: if matches!(kind.as_str(), "band" | "point" | "bin-ordinal")
                || (kind == "ordinal" && !raw_domain && spec.get("domain").is_some())
            {
                None
            } else {
                spec.get("unknown").cloned()
            },
            indices,
            kind,
        };
        if !raw_domain
            && !categorical
            && padding > 0.
            && scale.domain.len() >= 2
            && !["threshold", "quantile", "quantize"].contains(&scale.kind.as_str())
        {
            let span = (number(scale.range.last().unwrap()) - number(&scale.range[0])).abs();
            if span.is_finite() && span > 2. * padding {
                let last = scale.domain.len() - 1;
                let start = number(&scale.domain[0]);
                let a = scale.transform(start, start);
                let b = scale.transform(number(&scale.domain[last]), start);
                let extra = (b - a) * padding / (span - 2. * padding);
                scale.domain[0] = Value::Number(scale.untransform(a - extra, start));
                scale.domain[last] = Value::Number(scale.untransform(b + extra, start));
            }
        }
        if !raw_domain
            && spec.get("nice").is_some_and(crate::value::truthy)
            && scale.domain.len() >= 2
            && !categorical
        {
            let last = scale.domain.len() - 1;
            let a = number(&scale.domain[0]);
            let b = number(&scale.domain[last]);
            let count = match spec.get("nice") {
                Some(Value::Number(n)) => *n as usize,
                _ => 10,
            };
            let (lo, hi) = if ["time", "utc"].contains(&scale.kind.as_str()) {
                let nice = spec.get("nice").unwrap();
                let mut chosen = calendar_interval(a.min(b), a.max(b), count.max(1) as f64);
                if count == 0 && matches!(chosen.0, "millisecond" | "year") {
                    chosen.1 = 1;
                }
                let unit = nice
                    .get("interval")
                    .or_else(|| matches!(nice, Value::String(_)).then_some(nice))
                    .map(text);
                let step = nice
                    .get("step")
                    .map(number)
                    .unwrap_or(chosen.1 as f64)
                    .max(1.) as usize;
                let unit = unit.as_deref().unwrap_or(chosen.0);
                let low = calendar_floor(unit, a.min(b), step)?;
                let high = calendar_floor(unit, a.max(b), step)?;
                (
                    low,
                    if high < a.max(b) {
                        crate::expression::date::offset(unit, high, step as f64)?
                    } else {
                        high
                    },
                )
            } else if scale.kind == "log" {
                let log = |x: f64| x.abs().log(scale.base);
                if a < 0. && b < 0. {
                    (
                        -scale.base.powf(log(a.min(b)).ceil()),
                        -scale.base.powf(log(a.max(b)).floor()),
                    )
                } else {
                    (
                        scale.base.powf(log(a.min(b)).floor()),
                        scale.base.powf(log(a.max(b)).ceil()),
                    )
                }
            } else {
                let mut low = a.min(b);
                let mut high = a.max(b);
                let mut previous = 0.;
                for _ in 0..10 {
                    let step = tick_step(low, high, count as f64);
                    if !step.is_finite() || step <= 0. || step == previous {
                        break;
                    }
                    low = (low / step).floor() * step;
                    high = (high / step).ceil() * step;
                    previous = step;
                }
                (low, high)
            };
            scale.domain[0] = Value::Number(if a <= b { lo } else { hi });
            scale.domain[last] = Value::Number(if a <= b { hi } else { lo });
        }
        Ok(scale)
    }

    fn transform(&self, x: f64, start: f64) -> f64 {
        match self.kind.as_str() {
            "log" => {
                if start < 0. {
                    -(-x).ln()
                } else {
                    x.ln()
                }
            }
            "sqrt" if self.exponent == 1. => x,
            "sqrt" if self.exponent == 0.5 => {
                if x < 0. {
                    -(-x).sqrt()
                } else {
                    x.sqrt()
                }
            }
            "sqrt" => {
                if x < 0. {
                    -(-x).powf(self.exponent)
                } else {
                    x.powf(self.exponent)
                }
            }
            "pow" => x.signum() * x.abs().powf(self.exponent),
            "symlog" => x.signum() * (x.abs() / self.constant).ln_1p(),
            _ => x,
        }
    }
    fn untransform(&self, x: f64, start: f64) -> f64 {
        match self.kind.as_str() {
            "log" => {
                if start < 0. {
                    -(-x).exp()
                } else {
                    x.exp()
                }
            }
            "sqrt" if self.exponent == 1. => x,
            "sqrt" if self.exponent == 0.5 => {
                if x < 0. {
                    -x * x
                } else {
                    x * x
                }
            }
            "sqrt" => {
                if x < 0. {
                    -(-x).powf(1. / self.exponent)
                } else {
                    x.powf(1. / self.exponent)
                }
            }
            "pow" => x.signum() * x.abs().powf(1. / self.exponent),
            "symlog" => x.signum() * x.abs().exp_m1() * self.constant,
            _ => x,
        }
    }

    fn band_geometry(&self) -> (f64, f64, f64, bool) {
        let a = number(&self.range[0]);
        let b = number(self.range.last().unwrap());
        let reverse = b < a;
        let start = a.min(b);
        let stop = a.max(b);
        let n = self.domain.len() as f64;
        let inner = if self.kind == "point" {
            1.
        } else {
            self.padding_inner
        };
        let mut step = (stop - start) / (n - inner + self.padding_outer * 2.).max(1.);
        if self.round {
            step = step.floor();
        }
        let mut first = start + (stop - start - step * (n - inner)) * self.align;
        let mut band = step * (1. - inner);
        if self.round {
            first = first.round();
            band = band.round();
        }
        (first, step, band, reverse)
    }
    pub fn bandwidth(&self) -> f64 {
        if self.kind == "band" {
            self.band_geometry().2
        } else {
            0.
        }
    }
    pub fn step(&self) -> f64 {
        self.band_geometry().1
    }

    pub fn thresholds(&self) -> Vec<Value> {
        let n = self.range.len();
        match self.kind.as_str() {
            "threshold" => self.domain.clone(),
            "quantile" if !self.domain.is_empty() => (1..n)
                .map(|i| {
                    let p = (self.domain.len() - 1) as f64 * i as f64 / n as f64;
                    let lo = p.floor() as usize;
                    let hi = p.ceil() as usize;
                    Value::Number(
                        number(&self.domain[lo]) * (1. - p.fract())
                            + number(&self.domain[hi]) * p.fract(),
                    )
                })
                .collect(),
            "quantize" if !self.domain.is_empty() => {
                let a = number(&self.domain[0]);
                let b = number(self.domain.last().unwrap());
                (1..n)
                    .map(|i| Value::Number(a + (b - a) * i as f64 / n as f64))
                    .collect()
            }
            _ => vec![],
        }
    }

    pub(crate) fn range(&self, budget: &mut Budget) -> Result<Value, String> {
        if !self.interpolating || self.domain.len() < 2 || self.range.len() < 2 {
            budget.items(self.range.len())?;
            budget.charge(self.range.len())?;
            return self
                .range
                .iter()
                .map(|value| copy_value(value, budget, 0))
                .collect::<Result<Vec<_>, _>>()
                .map(Value::Array);
        }
        let count = if self.domain.len() == 3 { 3 } else { 2 };
        budget.items(count)?;
        budget.charge(count)?;
        let mut values = Vec::with_capacity(count);
        for i in 0..count {
            let t = i as f64 / (count - 1) as f64;
            let t = self.scheme_extent[0] + (self.scheme_extent[1] - self.scheme_extent[0]) * t;
            let p = t * (self.range.len() - 1) as f64;
            let index = (p.floor() as usize).min(self.range.len() - 2);
            values.push(interpolate(
                &self.range[index],
                &self.range[index + 1],
                p - index as f64,
                &self.interpolation,
                self.gamma,
                budget,
                0,
            )?);
        }
        Ok(Value::Array(values))
    }

    pub fn fraction(&self, value: f64) -> f64 {
        let start = self.domain.first().map(number).unwrap_or(f64::NAN);
        let stop = self.domain.last().map(number).unwrap_or(f64::NAN);
        if start == stop || !(stop - start).is_finite() {
            return 0.5;
        }
        let low = self.transform(start, start);
        let fraction = (self.transform(value, start) - low) / (self.transform(stop, start) - low);
        if self.clamp {
            fraction.clamp(0., 1.)
        } else {
            fraction
        }
    }

    pub(crate) fn gradient(
        &self,
        start: &Value,
        stop: &Value,
        count: f64,
        budget: &mut Budget,
    ) -> Result<Value, String> {
        use crate::value::object;
        budget.charge(self.domain.len().saturating_add(self.range.len()))?;
        budget.items(self.domain.len().max(self.range.len()))?;
        for value in self.domain.iter().chain(&self.range) {
            value_work(value, budget, 0)?;
        }
        if let Some(bins) = &self.bins {
            budget.items(bins.len())?;
            for value in bins {
                value_work(value, budget, 0)?;
            }
        }
        for key in self.indices.keys() {
            budget.charge(key.len().saturating_add(1))?;
        }
        let mut scale = self.clone();
        let min = self.domain.first().cloned().unwrap_or(Value::Null);
        let max = self.domain.last().cloned().unwrap_or(Value::Null);
        let span = number(&max) - number(&min);
        let expanded = span == 0. || span.is_nan();
        if expanded {
            if [
                "ordinal",
                "band",
                "point",
                "threshold",
                "quantile",
                "quantize",
                "bin-ordinal",
            ]
            .contains(&self.kind.as_str())
            {
                return Err(
                    "Gradient requires an interpolating scale for a zero or nonnumeric domain span"
                        .into(),
                );
            }
            scale.kind = "linear".into();
            scale.domain = vec![Value::Number(0.), Value::Number(1.)];
            scale.bins = None;
        }
        let mut fraction = Self::new(&object([
            (
                "type".into(),
                string(self.kind.strip_prefix("bin-").unwrap_or(&self.kind)),
            ),
            ("domain".into(), Value::Array(vec![min, max])),
            (
                "range".into(),
                Value::Array(vec![Value::Number(0.), Value::Number(1.)]),
            ),
            ("zero".into(), Value::Bool(false)),
            ("clamp".into(), Value::Bool(self.clamp)),
            ("base".into(), Value::Number(self.base)),
            ("exponent".into(), Value::Number(self.exponent)),
            ("constant".into(), Value::Number(self.constant)),
        ]))?;
        let mut values = if [
            "ordinal",
            "band",
            "point",
            "threshold",
            "quantile",
            "bin-ordinal",
        ]
        .contains(&scale.kind.as_str())
        {
            budget.charge(scale.domain.len())?;
            scale.domain.clone()
        } else {
            let count = if count == 0. || count.is_nan() {
                15.
            } else {
                count
            };
            let mut ticks = scale.ticks(count.max(0.) as usize as f64, budget)?;
            if ticks.first() != scale.domain.first() {
                ticks.insert(0, scale.domain[0].clone());
            }
            if ticks.last() != scale.domain.last() {
                ticks.push(scale.domain.last().unwrap().clone());
            }
            ticks
        };
        budget.items(values.len())?;
        budget.charge(values.len())?;
        let mut stops = Vec::with_capacity(values.len());
        for value in values.drain(..) {
            let runtime = R::from_value(&value, budget, 0)?;
            let offset = if expanded {
                value.clone()
            } else if !span.is_finite() {
                Value::Number(0.5)
            } else {
                if fraction.kind == "ordinal" {
                    let key = mcp_protocol_rust::json::stringify(&value);
                    let len = fraction.indices.len();
                    fraction.indices.entry(key).or_insert(len);
                }
                fraction.map(&runtime, budget)?.into_value(budget, 0)?
            };
            stops.push(object([
                ("offset".into(), offset),
                (
                    "color".into(),
                    scale.map(&runtime, budget)?.into_value(budget, 0)?,
                ),
            ]));
        }
        let point = |value: &Value, index: usize, fallback: f64| match value {
            Value::Array(values) => values.get(index).cloned().unwrap_or(Value::Null),
            _ => Value::Number(fallback),
        };
        Ok(object([
            ("gradient".into(), string("linear")),
            ("x1".into(), point(start, 0, 0.)),
            ("y1".into(), point(start, 1, 0.)),
            ("x2".into(), point(stop, 0, 1.)),
            ("y2".into(), point(stop, 1, 0.)),
            ("stops".into(), Value::Array(stops)),
        ]))
    }

    pub fn map(&self, value: &R, budget: &mut Budget) -> Result<R, String> {
        budget.charge(1)?;
        let unknown = |budget: &mut Budget| match &self.unknown {
            Some(value) => R::from_value(value, budget, 0),
            None => Ok(R::Undefined),
        };
        if matches!(value, R::Undefined) {
            return unknown(budget);
        }
        if ["ordinal", "band", "point"].contains(&self.kind.as_str()) {
            if let R::String(value) = value {
                budget.charge(value.len())?;
            }
            let value = value.clone().into_value(budget, 0)?;
            value_work(&value, budget, 0)?;
            let key = mcp_protocol_rust::json::stringify(&value);
            budget.charge(key.len().saturating_add(1).saturating_mul(
                (self.indices.len().saturating_add(1).ilog2() as usize + 1) * 12,
            ))?;
            let Some(mut index) = self.indices.get(&key).copied() else {
                return unknown(budget);
            };
            // JSON keys encode nonfinite numbers as null. Validate the indexed
            // candidate without performing another lookup or aliasing a null key.
            let candidate = self.domain.get(index);
            if let Value::Number(input) = &value {
                if !input.is_finite()
                    && !matches!(candidate, Some(Value::Number(domain))
                        if input == domain || (input.is_nan() && domain.is_nan()))
                {
                    return unknown(budget);
                }
            } else if matches!(value, Value::Null)
                && matches!(candidate, Some(Value::Number(domain)) if !domain.is_finite())
            {
                return unknown(budget);
            }
            if self.kind == "ordinal" {
                return R::from_value(&self.range[index % self.range.len()], budget, 0);
            }
            numeric(&self.range[0], budget)?;
            numeric(self.range.last().unwrap(), budget)?;
            let (start, step, _, reverse) = self.band_geometry();
            if reverse {
                index = self.domain.len() - 1 - index;
            }
            return Ok(R::Number(start + index as f64 * step));
        }
        if matches!(value, R::Null) {
            return unknown(budget);
        }
        value.coercion_work(budget)?;
        let x = value.number();
        if x.is_nan() {
            return unknown(budget);
        }
        if self.kind == "identity" {
            return Ok(R::Number(x));
        }
        if self.domain.is_empty() {
            return unknown(budget);
        }
        if self.kind == "bin-ordinal" {
            let mut low = 0;
            let mut high = self.domain.len();
            while low < high {
                let mid = low + (high - low) / 2;
                if numeric(&self.domain[mid], budget)? <= x {
                    low = mid + 1;
                } else {
                    high = mid;
                }
            }
            return if low == 0 {
                unknown(budget)
            } else {
                R::from_value(&self.range[(low - 1) % self.range.len()], budget, 0)
            };
        }
        if self.interpolating && self.domain.len() >= 2 && self.range.len() >= 2 {
            let start = numeric(&self.domain[0], budget)?;
            let a = self.transform(start, start);
            let b = self.transform(numeric(self.domain.last().unwrap(), budget)?, start);
            let x = self.transform(x, start);
            let mut t = if self.domain.len() == 3 {
                let mid = self.transform(numeric(&self.domain[1], budget)?, start);
                let direction = if mid < a { -1. } else { 1. };
                let k = if direction * x < direction * mid {
                    if mid == a { 0. } else { 0.5 / (mid - a) }
                } else if mid == b {
                    0.
                } else {
                    0.5 / (b - mid)
                };
                0.5 + (x - mid) * k
            } else if a == b {
                0.5
            } else {
                (x - a) * (1. / (b - a))
            };
            if self.clamp {
                t = t.clamp(0., 1.);
            }
            let t = self.scheme_extent[0] + (self.scheme_extent[1] - self.scheme_extent[0]) * t;
            let p = t * (self.range.len() - 1) as f64;
            let index = (p.floor() as usize).min(self.range.len() - 2);
            let result = interpolate(
                &self.range[index],
                &self.range[index + 1],
                p - index as f64,
                &self.interpolation,
                self.gamma,
                budget,
                0,
            )?;
            return R::from_value(&result, budget, 0);
        }
        let n = self.range.len();
        if ["threshold", "quantize", "quantile"].contains(&self.kind.as_str()) {
            budget.items(self.range.len())?;
            budget.items(self.domain.len())?;
            budget.charge(self.range.len())?;
            for value in &self.domain {
                value_work(value, budget, 0)?;
            }
            let thresholds = self.thresholds();
            let mut i = 0;
            for threshold in &thresholds {
                if x >= numeric(threshold, budget)? {
                    i += 1;
                } else {
                    break;
                }
            }
            let i = i.min(n - 1);
            return R::from_value(&self.range[i], budget, 0);
        }
        let n = self.domain.len().min(self.range.len());
        if n < 2 {
            return R::from_value(&self.range[0], budget, 0);
        }
        let start = numeric(&self.domain[0], budget)?;
        let stop = numeric(&self.domain[n - 1], budget)?;
        let x = if self.clamp {
            if start.is_nan() || stop.is_nan() {
                f64::NAN
            } else {
                let (min, max) = if stop < start {
                    (stop, start)
                } else {
                    (start, stop)
                };
                let x = if x > max || (x == 0. && max == 0. && max.is_sign_negative()) {
                    max
                } else {
                    x
                };
                if x < min || (x == 0. && min == 0. && !min.is_sign_negative()) {
                    min
                } else {
                    x
                }
            }
        } else {
            x
        };
        let x = self.transform(x, start);
        let descending = self.transform(start, start) > self.transform(stop, start);
        let domain_len = if n > 2 { self.domain.len() } else { n };
        let range_len = if n > 2 { self.range.len() } else { n };
        let mut low = if x.is_nan() { n - 1 } else { 1 };
        let mut high = n - 1;
        while low < high {
            let mid = (low + high) / 2;
            let index = if descending {
                domain_len - 1 - mid
            } else {
                mid
            };
            let endpoint = self.transform(numeric(&self.domain[index], budget)?, start);
            if endpoint <= x {
                low = mid + 1;
            } else {
                high = mid;
            }
        }
        let (left, right) = if descending {
            (domain_len - low, domain_len - 1 - low)
        } else {
            (low - 1, low)
        };
        let a = self.transform(numeric(&self.domain[left], budget)?, start);
        let span = self.transform(numeric(&self.domain[right], budget)?, start) - a;
        let t = if span == 0. { 0.5 } else { (x - a) / span };
        let (left, right) = if descending {
            (range_len - low, range_len - 1 - low)
        } else {
            (low - 1, low)
        };
        let result = interpolate(
            &self.range[left],
            &self.range[right],
            t,
            if self.round && self.interpolation == "value" {
                "number"
            } else {
                &self.interpolation
            },
            self.gamma,
            budget,
            0,
        )?;
        let result = if self.round && self.interpolation == "value" {
            match result {
                Value::Number(n) => Value::Number((n + 0.5).floor()),
                other => other,
            }
        } else {
            result
        };
        R::from_value(&result, budget, 0)
    }
    pub fn invert(&self, value: f64, budget: &mut Budget) -> Result<f64, String> {
        budget.charge(1)?;
        if self.domain.len() < 2 || self.range.len() < 2 {
            return Err("Scale has no numeric inverse".into());
        }
        let n = self.domain.len().min(self.range.len());
        let descending = crate::expression::binary(
            "<",
            R::from_value(&self.range[n - 1], budget, 0)?,
            R::from_value(&self.range[0], budget, 0)?,
            budget,
        )? == R::Bool(true);
        let domain_len = if n > 2 { self.domain.len() } else { n };
        let range_len = if n > 2 { self.range.len() } else { n };
        let mut low = if value.is_nan() { n - 1 } else { 1 };
        let mut high = n - 1;
        while low < high {
            let mid = (low + high) / 2;
            let index = if descending { range_len - 1 - mid } else { mid };
            let endpoint = numeric(&self.range[index], budget)?;
            if !matches!(self.range[index], Value::Null) && endpoint <= value {
                low = mid + 1;
            } else {
                high = mid;
            }
        }
        let (left, right) = if descending {
            (range_len - low, range_len - 1 - low)
        } else {
            (low - 1, low)
        };
        let a = numeric(&self.range[left], budget)?;
        let span = numeric(&self.range[right], budget)? - a;
        let t = if span == 0. { 0.5 } else { (value - a) / span };
        let start = if self.kind == "log" {
            numeric(&self.domain[0], budget)?
        } else {
            0.
        };
        let (left, right) = if descending {
            (domain_len - low, domain_len - 1 - low)
        } else {
            (low - 1, low)
        };
        let da = self.transform(numeric(&self.domain[left], budget)?, start);
        let db = self.transform(numeric(&self.domain[right], budget)?, start);
        let value = self.untransform(da * (1. - t) + db * t, start);
        if self.clamp {
            let a = numeric(&self.domain[0], budget)?;
            let b = numeric(&self.domain[n - 1], budget)?;
            if value.is_nan() || a.is_nan() || b.is_nan() {
                return Ok(f64::NAN);
            }
            let (min, max) = if b < a { (b, a) } else { (a, b) };
            let value = if value > max || (value == 0. && max == 0. && max.is_sign_negative()) {
                max
            } else {
                value
            };
            return Ok(
                if value < min || (value == 0. && min == 0. && !min.is_sign_negative()) {
                    min
                } else {
                    value
                },
            );
        }
        Ok(value)
    }
    pub fn ticks(&self, mut count: f64, budget: &mut Budget) -> Result<Vec<Value>, String> {
        budget.charge(1)?;
        if let Some(bins) = &self.bins {
            let a = numeric(&self.range[0], budget)?;
            let b = numeric(self.range.last().unwrap(), budget)?;
            let low = a.min(b).floor();
            let high = a.max(b).ceil();
            budget.items(bins.len())?;
            budget.charge(bins.len())?;
            let mut ticks = Vec::new();
            for value in bins {
                let mapped = self.map(&R::from_value(value, budget, 0)?, budget)?;
                if matches!(mapped, R::Undefined | R::Null) {
                    continue;
                }
                mapped.coercion_work(budget)?;
                let position = mapped.number();
                if position >= low && position <= high {
                    ticks.push((copy_value(value, budget, 0)?, position));
                }
            }
            budget.charge(
                ticks
                    .len()
                    .saturating_mul(ticks.len().saturating_add(1).ilog2() as usize + 1),
            )?;
            ticks.sort_by(|a, b| a.1.total_cmp(&b.1));
            if b < a {
                ticks.reverse();
            }
            let mut ticks = ticks
                .into_iter()
                .map(|(value, _)| value)
                .collect::<Vec<_>>();
            if count > 0. && ticks.len() > 1 {
                let endpoints = vec![
                    copy_value(&ticks[0], budget, 0)?,
                    copy_value(ticks.last().unwrap(), budget, 0)?,
                ];
                while ticks.len() as f64 > count && ticks.len() >= 3 {
                    budget.charge(ticks.len())?;
                    ticks = ticks.into_iter().step_by(2).collect();
                }
                if ticks.len() < 3 {
                    return Ok(endpoints);
                }
            }
            return Ok(ticks);
        }
        if ["ordinal", "band", "point", "threshold", "quantile"].contains(&self.kind.as_str()) {
            budget.items(self.domain.len())?;
            budget.charge(self.domain.len())?;
            for value in &self.domain {
                value_work(value, budget, 0)?;
            }
            return Ok(self.domain.clone());
        }
        if self.domain.is_empty() || count <= 0. || count.is_nan() {
            return Ok(vec![]);
        }
        let a = numeric(&self.domain[0], budget)?;
        let b = numeric(self.domain.last().unwrap(), budget)?;
        if a == b {
            budget.items(1)?;
            budget.charge(1)?;
            return Ok(vec![Value::Number(a)]);
        }
        if ["time", "utc"].contains(&self.kind.as_str()) {
            let (unit, step) = calendar_interval(a.min(b), a.max(b), count);
            return self.ticks_interval(unit, step, budget);
        }
        let mut start = a.min(b);
        let mut stop = a.max(b);
        let mut logarithmic = false;
        let mut negative = false;
        if self.kind == "log" && self.base > 1. {
            negative = a < 0. && b < 0.;
            let lo = if negative { -a.max(b) } else { a.min(b) };
            let hi = if negative { -a.min(b) } else { a.max(b) };
            if lo <= 0. || !hi.is_finite() {
                return Ok(vec![]);
            }
            let first = lo.log(self.base);
            let last = hi.log(self.base);
            let mut result = Vec::new();
            let sparse = if self.base.fract() == 0. && last - first < count && self.base <= 10000. {
                for exponent in first.floor() as i32..=last.ceil() as i32 {
                    budget.charge(1)?;
                    let power = self.base.powi(exponent);
                    for n in 1..self.base as usize {
                        budget.charge(1)?;
                        let value = n as f64 * power;
                        if value >= lo && value <= hi {
                            budget.items(result.len().saturating_add(1))?;
                            result.push(Value::Number(if negative { -value } else { value }));
                        }
                    }
                }
                (result.len().saturating_mul(2) as f64) < count
            } else {
                start = first;
                stop = last;
                count = count.min(last - first);
                logarithmic = true;
                false
            };
            if !sparse && !logarithmic {
                if negative {
                    result.reverse();
                }
                if a > b {
                    result.reverse();
                }
                return Ok(result);
            }
        }
        let (step, first, last) = loop {
            let step = tick_step(start, stop, count);
            if !step.is_finite() || step <= 0. {
                return Ok(vec![]);
            }
            let first = (start / step).ceil();
            let last = (stop / step).floor();
            if last < first && (0.5..2.).contains(&count) {
                budget.charge(1)?;
                count *= 2.;
                continue;
            }
            break (step, first, last);
        };
        let len = (last - first + 1.).clamp(0., 10000.) as usize;
        budget.items(len)?;
        budget.charge(len)?;
        let mut result = (0..len)
            .map(|i| {
                let value = if step < 1. {
                    (first + i as f64) / (1. / step)
                } else {
                    (first + i as f64) * step
                };
                Value::Number(if logarithmic {
                    let value = self.base.powf(value);
                    if negative { -value } else { value }
                } else {
                    value
                })
            })
            .collect::<Vec<_>>();
        if logarithmic && negative {
            result.reverse();
        }
        if a > b {
            result.reverse();
        }
        Ok(result)
    }
    pub fn ticks_interval(
        &self,
        unit: &str,
        step: usize,
        budget: &mut Budget,
    ) -> Result<Vec<Value>, String> {
        budget.charge(1)?;
        budget.charge(unit.len())?;
        if step == 0 {
            return Err("Time tick interval step must be positive".into());
        }
        let Some(first) = self.domain.first() else {
            return Ok(vec![]);
        };
        let a = numeric(first, budget)?;
        let b = numeric(self.domain.last().unwrap(), budget)?;
        let mut current = calendar_floor(unit, a.min(b), step)?;
        if current < a.min(b) {
            current = crate::expression::date::offset(unit, current, step as f64)?;
        }
        let mut ticks = Vec::new();
        while current <= a.max(b) && ticks.len() < 10000 {
            budget.items(ticks.len().saturating_add(1))?;
            budget.charge(1)?;
            ticks.push(Value::Number(current));
            // A filtered day interval restarts at the beginning of each month.
            let next = crate::expression::date::offset(unit, current, 1.)?;
            let mut next = calendar_floor(unit, next, step)?;
            if next <= current {
                next = crate::expression::date::offset(unit, current, step as f64)?;
                next = calendar_floor(unit, next, step)?;
            }
            if !next.is_finite() || next <= current {
                break;
            }
            current = next;
        }
        if a > b {
            ticks.reverse();
        }
        Ok(ticks)
    }
}

fn calendar_interval(start: f64, stop: f64, count: f64) -> (&'static str, usize) {
    const INTERVALS: [(&str, usize, f64); 18] = [
        ("second", 1, 1000.),
        ("second", 5, 5000.),
        ("second", 15, 15000.),
        ("second", 30, 30000.),
        ("minute", 1, 60000.),
        ("minute", 5, 300000.),
        ("minute", 15, 900000.),
        ("minute", 30, 1800000.),
        ("hour", 1, 3600000.),
        ("hour", 3, 10800000.),
        ("hour", 6, 21600000.),
        ("hour", 12, 43200000.),
        ("day", 1, 86400000.),
        ("day", 2, 172800000.),
        ("week", 1, 604800000.),
        ("month", 1, 2592000000.),
        ("month", 3, 7776000000.),
        ("year", 1, 31536000000.),
    ];
    let target = (stop - start) / count;
    let i = INTERVALS.partition_point(|(_, _, duration)| *duration <= target);
    if i == 0 {
        return (
            "millisecond",
            tick_step(start, stop, count).max(1.) as usize,
        );
    }
    if i == INTERVALS.len() {
        return (
            "year",
            tick_step(start / 31536000000., stop / 31536000000., count).max(1.) as usize,
        );
    }
    let chosen = if target / INTERVALS[i - 1].2 < INTERVALS[i].2 / target {
        i - 1
    } else {
        i
    };
    (INTERVALS[chosen].0, INTERVALS[chosen].1)
}

fn calendar_floor(unit: &str, time: f64, step: usize) -> Result<f64, String> {
    use crate::expression::date::{ceil, civil, offset, parts};
    let ceil = ceil(unit, time)?;
    let value = if ceil > time {
        offset(unit, ceil, -1.)?
    } else {
        ceil
    };
    let Some(p) = parts(value) else {
        return Ok(f64::NAN);
    };
    let step = step.max(1) as i64;
    Ok(match unit {
        "year" => civil(p.y.div_euclid(step) * step, 0, 1) as f64 * 86400000.,
        "month" => civil(p.y, p.m.div_euclid(step) * step, 1) as f64 * 86400000.,
        "day" | "date" => civil(p.y, p.m, (p.d - 1).div_euclid(step) * step + 1) as f64 * 86400000.,
        "hour" => value - p.h.rem_euclid(step) as f64 * 3600000.,
        "minute" => value - p.min.rem_euclid(step) as f64 * 60000.,
        "second" => value - p.s.rem_euclid(step) as f64 * 1000.,
        "millisecond" => (value / step as f64).floor() * step as f64,
        "week" => value,
        _ => return Err(format!("Unrecognized time interval: {unit}")),
    })
}

pub(crate) fn tick_step(start: f64, stop: f64, count: f64) -> f64 {
    if count == 0. {
        return 0.;
    }
    let raw = (stop - start) / count;
    let power = raw.log10().floor();
    let magnitude = 10_f64.powf(power);
    let error = raw / magnitude;
    magnitude
        * if error >= 50_f64.sqrt() {
            10.
        } else if error >= 10_f64.sqrt() {
            5.
        } else if error >= 2_f64.sqrt() {
            2.
        } else {
            1.
        }
}

fn copy_value(value: &Value, budget: &mut Budget, depth: usize) -> Result<Value, String> {
    value_work(value, budget, depth)?;
    Ok(value.clone())
}

fn numeric(value: &Value, budget: &mut Budget) -> Result<f64, String> {
    budget.charge(1)?;
    if matches!(value, Value::Array(_) | Value::String(_)) {
        value_work(value, budget, 0)?;
    }
    Ok(number(value))
}

fn interpolate(
    a: &Value,
    b: &Value,
    t: f64,
    mode: &str,
    gamma: f64,
    budget: &mut Budget,
    depth: usize,
) -> Result<Value, String> {
    budget.charge(1)?;
    if depth > 128 {
        return Err("Scale value nesting limit exceeded".into());
    }
    if mode == "number" {
        let a = numeric(a, budget)?;
        return Ok(Value::Number(a * (1. - t) + numeric(b, budget)? * t));
    }
    if mode == "value" {
        match b {
            Value::Null | Value::Bool(_) => return Ok(b.clone()),
            Value::Number(b) => return Ok(Value::Number(numeric(a, budget)? * (1. - t) + b * t)),
            Value::Array(values) => {
                budget.items(values.len())?;
                budget.charge(values.len())?;
                let mut output = Vec::with_capacity(values.len());
                for (index, value) in values.iter().enumerate() {
                    let value = match a {
                        Value::Array(left) => match left.get(index) {
                            Some(left) => {
                                interpolate(left, value, t, "value", 1., budget, depth + 1)?
                            }
                            None => copy_value(value, budget, depth + 1)?,
                        },
                        Value::String(left) => match left.get(index) {
                            Some(left) => {
                                budget.charge(1)?;
                                interpolate(
                                    &Value::String(vec![*left]),
                                    value,
                                    t,
                                    "value",
                                    1.,
                                    budget,
                                    depth + 1,
                                )?
                            }
                            None => copy_value(value, budget, depth + 1)?,
                        },
                        _ => copy_value(value, budget, depth + 1)?,
                    };
                    output.push(value);
                }
                return Ok(Value::Array(output));
            }
            Value::Object(values) => {
                budget.items(values.len())?;
                budget.charge(values.len().saturating_mul(2))?;
                let mut index = std::collections::BTreeMap::new();
                let levels = match a {
                    Value::Object(left) => {
                        budget.items(left.len())?;
                        // BTreeMap has at most eleven keys per node. This
                        // prepays comparisons, including common key prefixes.
                        let levels = (left.len().saturating_add(1).ilog2() as usize + 1) * 12;
                        for (key, value) in left {
                            budget.charge(key.len().saturating_add(1).saturating_mul(levels))?;
                            index.entry(key.as_slice()).or_insert(value);
                        }
                        levels
                    }
                    _ => 1,
                };
                let mut constant = Vec::with_capacity(values.len());
                let mut varying = Vec::new();
                for (key, value) in values {
                    budget.charge(key.len().saturating_add(1).saturating_mul(levels))?;
                    let left = match a {
                        Value::Object(_) => index.get(key.as_slice()).copied(),
                        Value::Array(left) => {
                            budget.charge(key.len().saturating_mul(3).saturating_add(20))?;
                            let key = String::from_utf16_lossy(key);
                            key.parse::<usize>()
                                .ok()
                                .filter(|index| index.to_string() == key)
                                .and_then(|index| left.get(index))
                        }
                        _ => None,
                    };
                    budget.charge(key.len())?;
                    if let Some(left) = left {
                        varying.push((
                            key.clone(),
                            interpolate(left, value, t, "value", 1., budget, depth + 1)?,
                        ));
                    } else {
                        constant.push((key.clone(), copy_value(value, budget, depth + 1)?));
                    }
                }
                constant.extend(varying);
                return Ok(Value::Object(constant));
            }
            Value::String(_) => {
                value_work(b, budget, depth)?;
                if crate::expression::color::parse(&text(b)).is_none() {
                    value_work(a, budget, depth)?;
                    return interpolate_string(&text(a), &text(b), t, budget);
                }
            }
        }
    }
    Ok(match (a, b) {
        (Value::Number(a), Value::Number(b)) => Value::Number(a + (b - a) * t),
        _ => {
            value_work(a, budget, depth)?;
            value_work(b, budget, depth)?;
            let invalid = || crate::expression::color::Color {
                space: "rgb",
                channels: [f64::NAN; 3],
                opacity: f64::NAN,
            };
            let a = crate::expression::color::parse(&text(a)).unwrap_or_else(invalid);
            let b = crate::expression::color::parse(&text(b)).unwrap_or_else(invalid);
            let blend = |a: f64, b: f64, t: f64| {
                if a.is_nan() {
                    b
                } else if b.is_nan() || a == b {
                    a
                } else {
                    a + (b - a) * t
                }
            };
            let space = match mode {
                "hsl" | "hsl-long" => "hsl",
                "lab" => "lab",
                "hcl" | "hcl-long" => "hcl",
                "cubehelix" | "cubehelix-long" => "cubehelix",
                _ => "rgb",
            };
            let (a, b) = (a.converted(space), b.converted(space));
            let (left, mut right) = (a.channels, b.channels);
            if matches!(mode, "hsl" | "hcl" | "cubehelix") {
                let delta = right[0] - left[0];
                if delta > 180. {
                    right[0] -= 360.;
                } else if delta < -180. {
                    right[0] += 360.;
                }
            }
            let color = crate::expression::color::Color {
                space,
                channels: std::array::from_fn(|i| {
                    if space == "rgb" && gamma != 1. {
                        if left[i] == right[i] || left[i].is_nan() || right[i].is_nan() {
                            blend(left[i], right[i], t)
                        } else {
                            let channel = blend(left[i].powf(gamma), right[i].powf(gamma), t);
                            if channel.abs() == 1. && (1. / gamma).is_infinite() {
                                f64::NAN
                            } else {
                                channel.powf(1. / gamma)
                            }
                        }
                    } else {
                        blend(
                            left[i],
                            right[i],
                            if space == "cubehelix" && i == 2 {
                                t.powf(gamma)
                            } else {
                                t
                            },
                        )
                    }
                }),
                opacity: blend(a.opacity, b.opacity, t),
            };
            budget.charge(if color.opacity.is_nan() || color.opacity >= 1. {
                64
            } else {
                720
            })?;
            string(&color.css())
        }
    })
}

fn interpolate_string(a: &str, b: &str, t: f64, budget: &mut Budget) -> Result<Value, String> {
    budget.charge(a.len().saturating_add(b.len()).saturating_mul(4))?;
    // Scan decimal tokens, including optional signs and exponents. Leave all
    // other text (and unmatched target tokens) exactly as authored in b.
    fn tokens(source: &str) -> impl Iterator<Item = std::ops::Range<usize>> + '_ {
        let bytes = source.as_bytes();
        let mut position = 0;
        std::iter::from_fn(move || {
            while position < bytes.len() {
                let start = position;
                let mut end = start;
                if matches!(bytes.get(end), Some(b'+' | b'-')) {
                    end += 1;
                }
                let integer = end;
                while bytes.get(end).is_some_and(u8::is_ascii_digit) {
                    end += 1;
                }
                let mut digits = end - integer;
                if bytes.get(end) == Some(&b'.') {
                    end += 1;
                    let fraction = end;
                    while bytes.get(end).is_some_and(u8::is_ascii_digit) {
                        end += 1;
                    }
                    digits += end - fraction;
                }
                if digits == 0 {
                    position += 1;
                    continue;
                }
                if matches!(bytes.get(end), Some(b'e' | b'E')) {
                    let mut exponent = end + 1;
                    if matches!(bytes.get(exponent), Some(b'+' | b'-')) {
                        exponent += 1;
                    }
                    let first = exponent;
                    while bytes.get(exponent).is_some_and(u8::is_ascii_digit) {
                        exponent += 1;
                    }
                    if exponent > first {
                        end = exponent;
                    }
                }
                position = end;
                return Some(start..end);
            }
            None
        })
    }
    let mut result = String::new();
    let mut position = 0;
    for (left, right) in tokens(a).zip(tokens(b)) {
        budget.charge(right.start - position)?;
        result.push_str(&b[position..right.start]);
        let left = &a[left];
        let target = &b[right.clone()];
        if left == target {
            budget.charge(target.len())?;
            result.push_str(target);
        } else {
            let left = left.parse::<f64>().unwrap_or(f64::NAN);
            let right = target.parse::<f64>().unwrap_or(f64::NAN);
            budget.charge(327)?;
            let value = text(&Value::Number(left * (1. - t) + right * t));
            budget.charge(value.len())?;
            result.push_str(&value);
        }
        position = right.end;
    }
    budget.charge(b.len() - position)?;
    result.push_str(&b[position..]);
    budget.charge(result.len())?;
    Ok(string(&result))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::value::{Value, string};
    fn parse(source: &str) -> Value {
        mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap()
    }
    #[test]
    fn scale_equality_distinguishes_only_top_level_domain_and_range_zero_signs() {
        let base = Scale::new(&parse(r#"{"domain":[0,8],"range":[0,100]}"#)).unwrap();
        assert_eq!(base, base.clone());
        for range in [false, true] {
            let mut left = base.clone();
            let mut right = base.clone();
            let values = if range {
                &mut right.range
            } else {
                &mut right.domain
            };
            values[0] = Value::Number(-0.);
            assert_ne!(left, right, "range={range}");
            let values = if range {
                &mut left.range
            } else {
                &mut left.domain
            };
            values[0] = Value::Number(-0.);
            assert_eq!(left, right);
            let values = if range {
                &mut left.range
            } else {
                &mut left.domain
            };
            values[0] = Value::Number(f64::NAN);
            assert_ne!(left, left.clone());
            let values = if range {
                &mut left.range
            } else {
                &mut left.domain
            };
            values[0] = Value::Array(vec![Value::Number(0.)]);
            let values = if range {
                &mut right.range
            } else {
                &mut right.domain
            };
            values[0] = Value::Array(vec![Value::Number(-0.)]);
            assert_eq!(left, right, "nested value semantics stay unchanged");
            let values = if range {
                &mut right.range
            } else {
                &mut right.domain
            };
            values.push(Value::Null);
            assert_ne!(left, right);
        }
        let mut left = base.clone();
        let mut right = base.clone();
        left.exponent = 0.;
        right.exponent = -0.;
        left.bins = Some(vec![Value::Number(0.)]);
        right.bins = Some(vec![Value::Number(-0.)]);
        left.unknown = Some(Value::Number(0.));
        right.unknown = Some(Value::Number(-0.));
        assert_eq!(left, right, "other fields retain ordinary equality");
        left.exponent = f64::NAN;
        assert_ne!(left, left.clone());
        right = base.clone();
        right.domain.pop();
        right.range.insert(0, Value::Number(8.));
        assert_ne!(base, right, "domain and range boundaries are distinct");
    }

    #[test]
    fn scale_equality_invalidates_cached_domain_and_range_in_both_zero_directions() {
        use crate::{context::RenderContext, prepare::evaluate_cached};
        let mut failures = Vec::new();
        for range in [false, true] {
            let source = if range { "range('s')" } else { "domain('s')" };
            for start in [0_f64, -0_f64] {
                let mut context = RenderContext::default();
                let mut scale = Scale::new(&parse(r#"{"domain":[0,8],"range":[0,100]}"#)).unwrap();
                let values = if range {
                    &mut scale.range
                } else {
                    &mut scale.domain
                };
                values[0] = Value::Number(start);
                context.scales.insert("s".into(), scale);
                let mut budget = Budget::new(100_000, 1000);
                let first =
                    evaluate_cached(source, source.into(), None, &context, &mut budget).unwrap();
                let same =
                    evaluate_cached(source, source.into(), None, &context, &mut budget).unwrap();
                assert_eq!(first, same, "same-sign cached array identity");
                let scale = context.scales.get_mut("s").unwrap();
                let values = if range {
                    &mut scale.range
                } else {
                    &mut scale.domain
                };
                values[0] = Value::Number(-start);
                let direct = context
                    .evaluate(source, &R::Undefined, &mut budget)
                    .unwrap();
                assert_eq!(
                    direct.get("0").unwrap().number().to_bits(),
                    (-start).to_bits()
                );
                let cached =
                    evaluate_cached(source, source.into(), None, &context, &mut budget).unwrap();
                if cached.get("0").unwrap().number().to_bits() != (-start).to_bits() {
                    failures.push((range, start.to_bits()));
                }
                let same =
                    evaluate_cached(source, source.into(), None, &context, &mut budget).unwrap();
                assert_eq!(cached, same, "new same-sign snapshot reuses cached array");
            }
        }
        assert!(failures.is_empty(), "stale cached sign: {failures:?}");
    }

    #[test]
    fn band_and_point_padding_match_recorded_geometry_after_range_resolution() {
        let fixture = parse(include_str!("../test/band-padding-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        let mut budget = Budget::new(1_000_000, 10_000);
        for case in cases {
            let scale = Scale::new(case.get("spec").unwrap()).unwrap();
            let expected = case.get("expected").unwrap();
            let Value::Array(positions) = expected.get("positions").unwrap() else {
                panic!()
            };
            let mut matches = true;
            for (key, expected) in ["a", "b", "c"].iter().zip(positions) {
                let actual = scale.map(&R::string(key), &mut budget).unwrap();
                matches &= (actual.number() - number(expected)).abs() < 1e-8;
            }
            matches &= (scale.bandwidth() - number(expected.get("band").unwrap())).abs() < 1e-8;
            matches &= (scale.step() - number(expected.get("stepSize").unwrap())).abs() < 1e-8;
            matches &= Value::Array(scale.range.clone()) == *expected.get("resolvedRange").unwrap();
            if !matches {
                failures.push(text(case.get("name").unwrap()));
            }
        }
        assert_eq!(cases.len(), 60);
        assert!(failures.is_empty(), "padding mismatches: {failures:?}");
    }

    #[test]
    fn interpolation_checks_budget_before_wide_objects_and_tokens() {
        let mut scale = Scale::new(&parse(r#"{"domain":[0,1],"range":[0,1]}"#)).unwrap();
        let wide = Value::Object(
            (0..64)
                .map(|i| {
                    (
                        format!("key{i}").encode_utf16().collect(),
                        Value::Number(i as f64),
                    )
                })
                .collect(),
        );
        for range in [
            vec![wide.clone(), wide],
            vec![string(&"x0 ".repeat(100)), string(&"x1 ".repeat(100))],
            vec![Value::Null, Value::Array(vec![Value::Number(1.); 64])],
        ] {
            scale.range = range;
            assert!(
                scale
                    .map(&R::Number(0.5), &mut Budget::new(32, 1000))
                    .is_err()
            );
            assert!(
                scale
                    .map(&R::Number(0.5), &mut Budget::new(100_000, 1000))
                    .is_ok()
            );
        }
    }
    #[test]
    fn interpolation_bounds_nested_and_copied_values() {
        let mut scale = Scale::new(&parse(r#"{"domain":[0,1],"range":[0,1]}"#)).unwrap();
        let nested = (0..130).fold(Value::Number(1.), |v, _| Value::Array(vec![v]));
        for left in [Value::Null, nested.clone()] {
            scale.range = vec![left, nested.clone()];
            assert!(
                scale
                    .map(&R::Number(0.5), &mut Budget::new(16, 1000))
                    .is_err()
            );
            assert!(
                scale
                    .map(&R::Number(0.5), &mut Budget::new(100_000, 1000))
                    .unwrap_err()
                    .contains("nesting limit")
            );
        }
        scale.range = vec![Value::Null, Value::Array(vec![Value::Number(1.); 8])];
        assert!(
            scale
                .map(&R::Number(0.5), &mut Budget::new(100_000, 4))
                .unwrap_err()
                .contains("item limit")
        );
    }
    #[test]
    fn mapping_and_tick_helpers_propagate_budget_exhaustion() {
        let scale = Scale::new(&parse(
            r#"{"domain":[0,10],"range":[0,100],"bins":[0,5,10]}"#,
        ))
        .unwrap();
        assert!(scale.map(&R::Number(5.), &mut Budget::new(0, 100)).is_err());
        assert!(scale.invert(50., &mut Budget::new(0, 100)).is_err());
        assert!(scale.ticks(5., &mut Budget::new(0, 100)).is_err());
        assert!(
            scale
                .ticks_interval("millisecond", 1, &mut Budget::new(0, 100))
                .is_err()
        );
    }
    #[test]
    fn generic_ranges_match_vega_6_5_reference() {
        let mut budget = Budget::new(1_000_000, 100_000);
        // Vega 6.5.0 View scales, snapshotting each result before the next call.
        // Object ranges are supplied through a signal, as required by the parser.
        let Value::Array(cases) = parse(include_str!("../test/scale-generic-reference.json"))
        else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let scale = Scale::new(case.get("spec").unwrap()).unwrap();
            let Value::Array(samples) = case.get("samples").unwrap() else {
                panic!()
            };
            for sample in samples {
                let Value::Array(pair) = sample else { panic!() };
                let actual = scale
                    .map(
                        &R::from_value(&pair[0], &mut budget, 0).unwrap(),
                        &mut budget,
                    )
                    .unwrap();
                let actual = actual.into_value(&mut budget, 0).unwrap();
                if actual != pair[1] {
                    failures.push(format!(
                        "{} at {:?}: {actual:?} != {:?}",
                        text(case.get("name").unwrap()),
                        pair[0],
                        pair[1]
                    ));
                    break;
                }
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }
    #[test]
    fn domain_edges_match_vega_6_5_reference() {
        let Value::Array(cases) = parse(include_str!("../test/scale-edge-reference.json")) else {
            panic!()
        };
        for case in cases {
            let scale = Scale::new(case.get("spec").unwrap()).unwrap();
            assert_eq!(
                &Value::Array(scale.domain),
                case.get("domain").unwrap(),
                "{case:?}"
            );
        }
    }
    #[test]
    fn numeric_interpolation_preserves_nonfinite_reference_arithmetic() {
        // Vega 6.5: number interpolation and rangeRound both use a*(1-t)+b*t.
        for interpolation in ["value", "number"] {
            for round in [false, true] {
                for clamp in [false, true] {
                    let interpolation_option = if interpolation == "value" {
                        String::new()
                    } else {
                        r#", "interpolate":"number""#.into()
                    };
                    let spec = parse(&format!(
                        r#"{{"domain":[-1,1],"range":[10,90],"zero":false,"round":{round},"clamp":{clamp}{interpolation_option}}}"#
                    ));
                    let scale = Scale::new(&spec).unwrap();
                    let mut budget = Budget::new(10_000, 1000);
                    for (input, expected) in [
                        (f64::NEG_INFINITY, if clamp { 10. } else { f64::NAN }),
                        (-2., if clamp { 10. } else { -30. }),
                        (-0.25, 40.),
                        (0., 50.),
                        (
                            0.123,
                            if round && interpolation == "value" {
                                55.
                            } else {
                                54.92
                            },
                        ),
                        (2., if clamp { 90. } else { 130. }),
                        (f64::INFINITY, if clamp { 90. } else { f64::NAN }),
                    ] {
                        let actual = scale.map(&R::Number(input), &mut budget).unwrap().number();
                        assert!(
                            (actual.is_nan() && expected.is_nan())
                                || (actual - expected).abs() < 1e-10,
                            "{interpolation} round={round} clamp={clamp} input={input}: {actual} != {expected}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn inverse_ordering_matches_recorded_ranges() {
        let Value::Array(cases) = parse(include_str!("../test/inverse-ordering-reference.json"))
        else {
            panic!()
        };
        let scalar = |value: &Value| value.get("number").map_or_else(|| number(value), number);
        let mut failures = Vec::new();
        for case in cases {
            let mut scale = Scale::new(case.get("scale").unwrap()).unwrap();
            for value in scale.domain.iter_mut().chain(&mut scale.range) {
                if value.get("number").is_some() {
                    *value = Value::Number(scalar(value));
                }
            }
            let Value::Array(samples) = case.get("samples").unwrap() else {
                panic!()
            };
            for sample in samples {
                let Value::Array(pair) = sample else { panic!() };
                let input = scalar(&pair[0]);
                let expected = scalar(&pair[1]);
                let actual = scale
                    .invert(input, &mut Budget::new(100_000, 1000))
                    .unwrap();
                if actual.to_bits() != expected.to_bits() && !(actual.is_nan() && expected.is_nan())
                {
                    failures.push((text(case.get("id").unwrap()), input, expected, actual));
                }
            }
        }
        assert!(failures.is_empty(), "{failures:?}");
    }

    #[test]
    fn inverse_ordering_charges_endpoint_coercion_and_preserves_budget_boundaries() {
        for nested in [false, true] {
            for clamp in [false, true] {
                let items = if nested { 3 } else { 0 };
                let mut costs = Vec::new();
                for padding in [0, 4096] {
                    let mut scale = Scale::new(&parse(&format!(
                        r#"{{"domain":[1,4,9],"range":[100,50,0],"zero":false,"clamp":{clamp}}}"#
                    )))
                    .unwrap();
                    let endpoint = string(&format!("{}100", " ".repeat(padding)));
                    scale.range[0] = if nested {
                        Value::Array(vec![endpoint])
                    } else {
                        endpoint
                    };
                    for input in [20., f64::NAN, f64::INFINITY] {
                        let mut budget = Budget::new(100_000, items);
                        let expected = scale.invert(input, &mut budget).unwrap();
                        let used = 100_000 - budget.remaining;
                        let actual = scale.invert(input, &mut Budget::new(used, items)).unwrap();
                        assert!(
                            actual.to_bits() == expected.to_bits()
                                || actual.is_nan() && expected.is_nan()
                        );
                        assert!(
                            scale
                                .invert(input, &mut Budget::new(used - 1, items))
                                .unwrap_err()
                                .contains("operation limit")
                        );
                        if nested {
                            assert!(
                                scale
                                    .invert(input, &mut Budget::new(100_000, items - 1))
                                    .unwrap_err()
                                    .contains("item limit")
                            );
                        }
                        costs.push(used);
                    }
                }
                for (short, long) in costs[..3].iter().zip(&costs[3..]) {
                    assert!(long - short >= 4096);
                }
            }
        }
    }

    #[test]
    fn inverse_interpolation_and_clamp_match_recorded_continuous_scales() {
        let fixture = parse(include_str!("../test/scale-inverse-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let Value::Array(inputs) = fixture.get("inputs").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let scale = Scale::new(case.get("scale").unwrap()).unwrap();
            let Value::Array(expected) = case.get("expected").unwrap() else {
                panic!()
            };
            let mut budget = Budget::new(100_000, 1000);
            for (input, expected) in inputs.iter().zip(expected) {
                let actual = scale
                    .invert(number(input.get("value").unwrap()), &mut budget)
                    .unwrap();
                let expected = number(expected);
                if !(actual == expected
                    || actual.is_nan() && expected.is_nan()
                    || actual.is_finite()
                        && expected.is_finite()
                        && (actual - expected).abs() <= 1e-10 * expected.abs().max(1.))
                {
                    failures.push(format!(
                        "{} / {}: {actual} != {expected}",
                        text(case.get("name").unwrap()),
                        text(input.get("expr").unwrap())
                    ));
                }
            }
            assert!(scale.invert(0.5, &mut Budget::new(0, 1000)).is_err());
        }
        assert_eq!(cases.len(), 66);
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn inverse_clamp_charges_endpoint_reads_before_finite_and_nan_returns() {
        for kind in ["linear", "log"] {
            let scale = Scale::new(&parse(&format!(
                r#"{{"type":"{kind}","domain":[2,8],"range":[0,1],"zero":false,"clamp":true}}"#
            )))
            .unwrap();
            for input in [0.5, f64::INFINITY, f64::NAN] {
                let mut budget = Budget::new(100, 0);
                let expected = scale.invert(input, &mut budget).unwrap();
                let used = 100 - budget.remaining;
                let actual = scale.invert(input, &mut Budget::new(used, 0)).unwrap();
                assert!(actual == expected || actual.is_nan() && expected.is_nan());
                assert!(
                    scale
                        .invert(input, &mut Budget::new(used - 1, 0))
                        .unwrap_err()
                        .contains("operation limit")
                );
            }
        }
    }

    #[test]
    fn linear_piecewise_clamp_and_reverse() {
        let mut budget = Budget::new(1_000_000, 100_000);
        let s = Scale::new(&parse(
            r#"{"type":"linear","domain":[0,10,20],"range":[0,100,150],"zero":false}"#,
        ))
        .unwrap();
        assert_eq!(
            s.map(&R::Number(15.), &mut budget).unwrap(),
            R::Number(125.)
        );
        let s = Scale::new(&parse(r#"{"type":"linear","domain":[10,20],"range":[0,100],"zero":false,"clamp":true,"reverse":true}"#)).unwrap();
        assert_eq!(s.map(&R::Number(5.), &mut budget).unwrap(), R::Number(100.));
        assert_eq!(s.invert(25., &mut budget).unwrap(), 17.5);
    }
    #[test]
    fn bands_points_and_ordinal_preserve_domain() {
        let mut budget = Budget::new(1_000_000, 100_000);
        let s = Scale::new(&parse(
            r#"{"type":"band","domain":["a","b","c"],"range":[0,300],"padding":0.1}"#,
        ))
        .unwrap();
        assert!((s.bandwidth() - 87.0967741935484).abs() < 1e-10);
        assert!(
            (s.map(&R::string("a"), &mut budget).unwrap().number() - 9.677419354838719).abs()
                < 1e-10
        );
        let s = Scale::new(&parse(
            r#"{"type":"point","domain":["a","b","c"],"range":[0,100]}"#,
        ))
        .unwrap();
        assert_eq!(s.map(&R::string("b"), &mut budget).unwrap(), R::Number(50.));
        let s = Scale::new(&parse(
            r#"{"type":"ordinal","domain":["a","b","c"],"range":["red","blue"]}"#,
        ))
        .unwrap();
        assert_eq!(
            s.map(&R::string("c"), &mut budget).unwrap(),
            R::string("red")
        );
    }
    #[test]
    fn bin_ordinal_uses_lower_boundaries_and_cycles_the_range() {
        let mut budget = Budget::new(1_000_000, 100_000);
        let scale = Scale::new(&parse(
            r#"{"type":"bin-ordinal","domain":[5,10,20],"range":["red","blue"]}"#,
        ))
        .unwrap();
        assert_eq!(Value::Array(scale.domain.clone()), parse("[5,10,20]"));
        for (value, color) in [
            (4., R::Undefined),
            (5., R::string("red")),
            (9.9, R::string("red")),
            (10., R::string("blue")),
            (20., R::string("red")),
            (30., R::string("red")),
        ] {
            assert_eq!(scale.map(&R::Number(value), &mut budget).unwrap(), color);
        }
        assert_eq!(scale.map(&R::Null, &mut budget).unwrap(), R::Undefined);
        assert_eq!(
            scale.map(&R::Number(f64::NAN), &mut budget).unwrap(),
            R::Undefined
        );
        let scale = Scale::new(&parse(
            r#"{"domain":[0,10],"range":[0,100],"bins":[0,3,6,9]}"#,
        ))
        .unwrap();
        assert_eq!(
            scale.ticks(3., &mut budget).unwrap(),
            vec![Value::Number(0.), Value::Number(9.)]
        );
        assert_eq!(
            scale.ticks(5., &mut budget).unwrap(),
            vec![
                Value::Number(0.),
                Value::Number(3.),
                Value::Number(6.),
                Value::Number(9.)
            ]
        );
    }
    #[test]
    fn color_interpolation_preserves_opacity_and_transparent_channel_semantics() {
        let mut budget = Budget::new(1_000_000, 100_000);
        for (range, expected) in [
            (
                r#"["transparent","red"]"#,
                [
                    "rgba(255, 0, 0, 0)",
                    "rgba(255, 0, 0, 0.5)",
                    "rgb(255, 0, 0)",
                ],
            ),
            (
                r#"["rgba(255,0,0,0.2)","rgba(0,0,255,0.8)"]"#,
                [
                    "rgba(255, 0, 0, 0.2)",
                    "rgba(128, 0, 128, 0.5)",
                    "rgba(0, 0, 255, 0.8)",
                ],
            ),
            (
                r#"["rgba(255,0,0,0)","blue"]"#,
                [
                    "rgba(0, 0, 255, 0)",
                    "rgba(0, 0, 255, 0.5)",
                    "rgb(0, 0, 255)",
                ],
            ),
        ] {
            let scale =
                Scale::new(&parse(&format!(r#"{{"domain":[0,1],"range":{range}}}"#))).unwrap();
            for (t, expected) in [0., 0.5, 1.].into_iter().zip(expected) {
                assert_eq!(
                    scale.map(&R::Number(t), &mut budget).unwrap(),
                    R::string(expected)
                );
            }
        }
    }
    #[test]
    fn authored_color_spaces_and_rgb_gamma_match_reference() {
        let mut budget = Budget::new(1_000_000, 100_000);
        for (mode, expected) in [
            (r#""hsl""#, "rgb(255, 0, 255)"),
            (r#""hsl-long""#, "rgb(0, 255, 0)"),
            (r#""lab""#, "rgb(193, 0, 136)"),
            (r#""hcl""#, "rgb(245, 0, 134)"),
            (r#""hcl-long""#, "rgb(0, 130, 64)"),
            (r#"{"type":"rgb","gamma":2.2}"#, "rgb(186, 0, 186)"),
            (r#"{"type":"rgb","gamma":null}"#, "rgb(128, 0, 128)"),
            (r#"{"type":"rgb","gamma":0}"#, "rgb(0, 0, 0)"),
        ] {
            let scale = Scale::new(&parse(&format!(
                r#"{{"domain":[0,1],"range":["red","blue"],"interpolate":{mode}}}"#
            )))
            .unwrap();
            assert_eq!(
                scale.map(&R::Number(0.5), &mut budget).unwrap(),
                R::string(expected)
            );
        }
    }
    #[test]
    fn cubehelix_color_interpolation_matches_recorded_reference() {
        let mut budget = Budget::new(1_000_000, 100_000);
        let Value::Array(cases) = parse(include_str!("../test/color-interpolation-reference.json"))
        else {
            panic!()
        };
        for case in cases {
            let scale = Scale::new(case.get("spec").unwrap()).unwrap();
            let Value::Array(samples) = case.get("samples").unwrap() else {
                panic!()
            };
            for sample in samples {
                let Value::Array(pair) = sample else { panic!() };
                assert_eq!(
                    scale
                        .map(
                            &R::from_value(&pair[0], &mut budget, 0).unwrap(),
                            &mut budget
                        )
                        .unwrap(),
                    R::from_value(&pair[1], &mut budget, 0).unwrap(),
                    "{case:?}"
                );
            }
        }
    }
    #[test]
    fn quantile_domains_ignore_nulls_before_selecting_boundaries() {
        let mut budget = Budget::new(1_000_000, 100_000);
        let scale = Scale::new(&parse(
            r#"{"type":"quantile","domain":[null,0,1,2,3],"range":["a","b","c"]}"#,
        ))
        .unwrap();
        assert_eq!(Value::Array(scale.domain.clone()), parse("[0,1,2,3]"));
        assert_eq!(
            scale.map(&R::Number(0.8), &mut budget).unwrap(),
            R::string("a")
        );
        assert_eq!(
            scale.map(&R::Number(1.), &mut budget).unwrap(),
            R::string("b")
        );
    }
    #[test]
    fn sqrt_exponents_match_recorded_map_and_inverse_values() {
        let fixture = parse(include_str!("../test/sqrt-exponent-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let runtime = |v: &Value| match v.get("type").map(text).as_deref() {
            Some("undefined") => R::Undefined,
            Some("number") => R::Number(number(v.get("value").unwrap())),
            _ => R::from_value(v, &mut Budget::new(1000, 100), 0).unwrap(),
        };
        let mut failures = Vec::new();
        for case in cases {
            let spec = case.get("scale").unwrap();
            let scale = Scale::new(spec).unwrap();
            assert_eq!(scale.kind, "sqrt");
            let nonlinear = spec
                .get("exponent")
                .is_some_and(|v| ![0.5, 1.].contains(&number(v)));
            for (inputs, expected, invert) in [
                ("mapInputs", "expectedMap", false),
                ("inverseInputs", "expectedInvert", true),
            ] {
                let Value::Array(inputs) = fixture.get(inputs).unwrap() else {
                    panic!()
                };
                let Value::Array(expected) = case.get(expected).unwrap() else {
                    panic!()
                };
                for (index, (input, expected)) in inputs.iter().zip(expected).enumerate() {
                    let mut budget = Budget::new(100_000, 1000);
                    let input = runtime(input);
                    let actual = if invert {
                        R::Number(scale.invert(input.number(), &mut budget).unwrap())
                    } else {
                        scale.map(&input, &mut budget).unwrap()
                    };
                    let expected = runtime(expected);
                    let (exact, close) = match (&actual, &expected) {
                        (R::Number(a), R::Number(b)) => (
                            a.to_bits() == b.to_bits() || a.is_nan() && b.is_nan(),
                            nonlinear
                                && a.is_finite()
                                && b.is_finite()
                                && *a != 0.
                                && *b != 0.
                                && (a - b).abs() <= 1e-10 * b.abs().max(1.),
                        ),
                        _ => (actual == expected, false),
                    };
                    if !exact && close {
                        eprintln!(
                            "sqrt numeric ULP {} inverse={invert} index={index}: actual={actual:?} expected={expected:?}",
                            text(case.get("id").unwrap())
                        );
                    }
                    if !exact && !close {
                        failures.push(format!("{} inverse={invert} index={index}: actual={actual:?} expected={expected:?}", text(case.get("id").unwrap())));
                    }
                }
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn sqrt_half_inverse_normalizes_negative_zero_like_reference() {
        for exponent in [None, Some(0.5)] {
            let mut spec =
                parse(r#"{"type":"sqrt","domain":[-0,-0],"range":[0,100],"zero":false}"#);
            if let Some(exponent) = exponent {
                crate::value::set_field(&mut spec, "exponent", Value::Number(exponent)).unwrap();
            }
            let scale = Scale::new(&spec).unwrap();
            for input in [-0., 0., 50.] {
                let actual = scale.invert(input, &mut Budget::new(1000, 100)).unwrap();
                assert_eq!(
                    actual.to_bits(),
                    0f64.to_bits(),
                    "{exponent:?}/{input:?}: {actual:?}"
                );
            }
            assert_eq!(scale.exponent, 0.5);
        }
    }

    #[test]
    fn sqrt_gradients_clone_authored_exponents() {
        let fixture = parse(include_str!("../test/sqrt-exponent-reference.json"));
        let Value::Array(cases) = fixture.get("gradients").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let scale = Scale::new(case.get("scale").unwrap()).unwrap();
            let actual = scale
                .gradient(
                    &parse("[0,0]"),
                    &parse("[1,0]"),
                    4.,
                    &mut Budget::new(100_000, 1000),
                )
                .unwrap();
            let Value::Array(actual) = actual.get("stops").unwrap() else {
                panic!()
            };
            let Value::Array(expected) = case.get("expected").unwrap().get("stops").unwrap() else {
                panic!()
            };
            assert_eq!(actual.len(), expected.len());
            for (index, (a, b)) in actual.iter().zip(expected).enumerate() {
                if (number(a.get("offset").unwrap()) - number(b.get("offset").unwrap())).abs()
                    > 1e-12
                    || a.get("color") != b.get("color")
                {
                    failures.push(format!(
                        "{}/{}: {a:?} != {b:?}",
                        text(case.get("id").unwrap()),
                        index
                    ));
                }
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn sqrt_retained_exponent_updates_and_forced_controls() {
        let fixture = parse(include_str!("../test/sqrt-exponent-reference.json"));
        let Value::Array(states) = fixture.get("retained").unwrap() else {
            panic!()
        };
        let mut view = crate::engine::View::default();
        for (index, state) in states.iter().enumerate() {
            let mut options = crate::value::object([
                ("format".into(), string("view")),
                (
                    "signals".into(),
                    crate::value::object([("e".into(), state.get("input").unwrap().clone())]),
                ),
            ]);
            if state.get("force") == Some(&Value::Bool(true)) {
                crate::value::set_field(&mut options, "forceSignals", parse(r#"["e"]"#)).unwrap();
            }
            let mut request = crate::value::object([("options".into(), options)]);
            if index == 0 {
                crate::value::set_field(
                    &mut request,
                    "spec",
                    fixture.get("retainedSpec").unwrap().clone(),
                )
                .unwrap();
            }
            let output = view
                .render_request(mcp_protocol_rust::json::stringify(&request).as_bytes())
                .unwrap();
            let output = mcp_protocol_rust::json::parse(&output, Default::default()).unwrap();
            let mut wire = output
                .get("state")
                .unwrap()
                .get("signalsGraph")
                .unwrap()
                .clone();
            let Value::Array(mut nodes) = wire.get("nodes").unwrap().clone() else {
                panic!()
            };
            for node in &mut nodes {
                let Value::Object(fields) = node else {
                    panic!()
                };
                fields.retain(|(key, _)| String::from_utf16_lossy(key) != "id");
            }
            crate::value::set_field(&mut wire, "nodes", Value::Array(nodes)).unwrap();
            let signals = crate::expression::transport::GraphTracker::default()
                .decode(&wire, &mut Budget::new(100_000, 1000))
                .unwrap();
            for key in ["mapped", "inverted"] {
                let actual = signals.field(&format!("$.{key}")).number();
                let expected = number(state.get("upstream").unwrap().get(key).unwrap());
                assert!(
                    (actual - expected).abs() <= 1e-10 * expected.abs().max(1.),
                    "{} {key}: {actual} != {expected}",
                    text(state.get("name").unwrap())
                );
            }
        }
    }

    #[test]
    fn sqrt_dispatch_preserves_budget_boundaries_and_recovery() {
        for exponent in [0.5, 1., 2., -1.] {
            let scale = Scale::new(&parse(&format!(r#"{{"type":"sqrt","domain":["1","9"],"range":[0,100],"zero":false,"exponent":{exponent}}}"#))).unwrap();
            for invert in [false, true] {
                let run = |budget: &mut Budget| {
                    if invert {
                        scale.invert(50., budget)
                    } else {
                        scale.map(&R::Number(4.), budget).map(|v| v.number())
                    }
                };
                let mut budget = Budget::new(100_000, 1000);
                let expected = run(&mut budget).unwrap();
                let used = 100_000 - budget.remaining;
                assert!(
                    run(&mut Budget::new(used - 1, 1000))
                        .unwrap_err()
                        .contains("operation limit")
                );
                assert_eq!(
                    run(&mut Budget::new(used, 1000)).unwrap().to_bits(),
                    expected.to_bits()
                );
            }
            let mut budget = Budget::new(100_000, 1000);
            let expected = scale
                .gradient(&Value::Null, &Value::Null, 4., &mut budget)
                .unwrap();
            let used = 100_000 - budget.remaining;
            assert!(
                scale
                    .gradient(
                        &Value::Null,
                        &Value::Null,
                        4.,
                        &mut Budget::new(used - 1, 1000)
                    )
                    .unwrap_err()
                    .contains("operation limit")
            );
            assert_eq!(
                scale
                    .gradient(&Value::Null, &Value::Null, 4., &mut Budget::new(used, 1000))
                    .unwrap(),
                expected
            );
            assert!(
                scale
                    .gradient(&Value::Null, &Value::Null, 4., &mut Budget::new(100_000, 1))
                    .unwrap_err()
                    .contains("item limit")
            );
            assert_eq!(scale.kind, "sqrt");
            assert_eq!(
                scale.domain,
                match parse(r#"["1","9"]"#) {
                    Value::Array(values) => values,
                    _ => unreachable!(),
                }
            );
        }
    }

    #[test]
    fn nonlinear_scales_and_threshold_boundaries() {
        let mut budget = Budget::new(1_000_000, 100_000);
        for (kind, x, want) in [("log", 10., 50.), ("sqrt", 25., 6.25), ("pow", 50., 25.)] {
            let low = if kind == "log" { 1. } else { 0. };
            let s=Scale::new(&parse(&format!(r#"{{"type":"{kind}","domain":[{low},100],"range":[0,100],"zero":false,"exponent":2}}"#))).unwrap();
            assert!((s.map(&R::Number(x), &mut budget).unwrap().number() - want).abs() < 1e-8);
        }
        let default_sqrt = Scale::new(&parse(
            r#"{"type":"sqrt","domain":[0,100],"range":[0,100],"zero":false}"#,
        ))
        .unwrap();
        assert_eq!(
            default_sqrt.map(&R::Number(25.), &mut budget).unwrap(),
            R::Number(50.)
        );
        let s = Scale::new(&parse(
            r#"{"type":"threshold","domain":[5,10],"range":["a","b","c"]}"#,
        ))
        .unwrap();
        assert_eq!(s.map(&R::Number(5.), &mut budget).unwrap(), R::string("b"));
        let s = Scale::new(&parse(
            r#"{"type":"quantile","domain":[1,2,3,4],"range":["a","b"]}"#,
        ))
        .unwrap();
        assert_eq!(s.map(&R::Number(2.5), &mut budget).unwrap(), R::string("b"));
    }
    #[test]
    fn numerical_ticks_do_not_accumulate_rounding_error() {
        let mut budget = Budget::new(1_000_000, 100_000);
        let s = Scale::new(&parse(r#"{"domain":[0,1],"range":[0,100]}"#)).unwrap();
        assert_eq!(
            s.ticks(5., &mut budget).unwrap(),
            vec![0., 0.2, 0.4, 0.6, 0.8, 1.]
                .into_iter()
                .map(Value::Number)
                .collect::<Vec<_>>()
        );
    }
    #[test]
    fn calendar_ticks_follow_month_boundaries_and_leap_days() {
        let mut budget = Budget::new(1_000_000, 100_000);
        let s = Scale::new(&parse(
            r#"{"type":"utc","domain":[1579046400000,1592611200000],"range":[0,100]}"#,
        ))
        .unwrap();
        assert_eq!(
            s.ticks(5., &mut budget).unwrap(),
            [
                1580515200000.,
                1583020800000.,
                1585699200000.,
                1588291200000.,
                1590969600000.
            ]
            .map(Value::Number)
        );
        let s = Scale::new(&parse(
            r#"{"type":"time","domain":[1582761600000,1583193600000],"range":[0,100]}"#,
        ))
        .unwrap();
        assert_eq!(
            s.ticks(5., &mut budget).unwrap(),
            [
                1582761600000.,
                1582848000000.,
                1582934400000.,
                1583020800000.,
                1583107200000.,
                1583193600000.
            ]
            .map(Value::Number)
        );
        let s = Scale::new(&parse(
            r#"{"type":"utc","domain":[1577836802000,1577836819000],"range":[0,100]}"#,
        ))
        .unwrap();
        assert_eq!(
            s.ticks(5., &mut budget).unwrap(),
            [1577836805000., 1577836810000., 1577836815000.].map(Value::Number)
        );
    }
    #[test]
    fn nice_uses_calendar_and_logarithmic_boundaries() {
        let mut budget = Budget::new(1_000_000, 100_000);
        let s=Scale::new(&parse(r#"{"type":"utc","domain":[1579046400000,1592611200000],"range":[0,100],"nice":"month"}"#)).unwrap();
        assert_eq!(
            s.domain,
            [1577836800000., 1593561600000.].map(Value::Number)
        );
        let s = Scale::new(&parse(
            r#"{"type":"log","domain":[3,40],"range":[0,100],"nice":true}"#,
        ))
        .unwrap();
        assert_eq!(s.domain, [1., 100.].map(Value::Number));
        assert_eq!(
            s.ticks(5., &mut budget).unwrap(),
            [
                1., 2., 3., 4., 5., 6., 7., 8., 9., 10., 20., 30., 40., 50., 60., 70., 80., 90.,
                100.
            ]
            .map(Value::Number)
        );
    }
    #[test]
    fn fractional_ticks_charge_retry_output_and_preserve_authoritative_scale() {
        for (source, count) in [
            (
                r#"{"domain":[1.05,1.85],"range":[0,100],"zero":false}"#,
                0.5,
            ),
            (
                r#"{"type":"log","domain":[3,48],"base":2.5,"range":[0,100]}"#,
                0.5,
            ),
            (
                r#"{"type":"log","domain":[1.05,1.85],"range":[0,100]}"#,
                1.5,
            ),
            (
                r#"{"type":"utc","domain":[1577836800000,1577923200000],"range":[0,100]}"#,
                1.5,
            ),
        ] {
            let scale = Scale::new(&parse(source)).unwrap();
            let before = scale.clone();
            let mut budget = Budget::new(10000, 1000);
            let expected = scale.ticks(count, &mut budget).unwrap();
            assert!(!expected.is_empty());
            let charged = 10000 - budget.remaining;
            assert!(charged > expected.len());
            assert_eq!(
                scale
                    .ticks(count, &mut Budget::new(charged, expected.len()))
                    .unwrap(),
                expected
            );
            assert!(
                scale
                    .ticks(count, &mut Budget::new(charged - 1, 1000))
                    .unwrap_err()
                    .contains("operation limit")
            );
            assert!(
                scale
                    .ticks(count, &mut Budget::new(10000, expected.len() - 1))
                    .unwrap_err()
                    .contains("item limit")
            );
            assert_eq!(scale, before);
            assert_eq!(
                scale.ticks(count, &mut Budget::new(10000, 1000)).unwrap(),
                expected
            );
        }
    }

    #[test]
    fn fractional_tick_migration_preserves_nice_and_gradient_count_admission() {
        for kind in ["linear", "utc"] {
            for (fraction, integer) in [(0.5, 0), (1.5, 1), (3.5, 3)] {
                let make = |nice: f64| {
                    Scale::new(&parse(&format!(
                    r#"{{"type":"{kind}","domain":[3,47],"range":[0,100],"zero":false,"nice":{nice}}}"#
                ))).unwrap()
                };
                assert_eq!(make(fraction).domain, make(integer as f64).domain);
            }
        }
        let scale = Scale::new(&parse(
            r#"{"domain":[0,10],"range":["red","blue"],"zero":false}"#,
        ))
        .unwrap();
        let start = parse("[0,0]");
        let stop = parse("[1,0]");
        for (fraction, integer) in [(0.5, -1.), (1.5, 1.), (3.5, 3.)] {
            assert_eq!(
                scale
                    .gradient(&start, &stop, fraction, &mut Budget::new(100000, 1000))
                    .unwrap(),
                scale
                    .gradient(&start, &stop, integer, &mut Budget::new(100000, 1000))
                    .unwrap()
            );
        }
    }

    #[test]
    fn sparse_log_ticks_match_recorded_fallback_and_controls() {
        let fixture = parse(include_str!("../test/log-sparse-ticks-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let Value::Array(states) = case.get("states").unwrap() else {
                panic!()
            };
            for state in states {
                let scale = Scale::new(state.get("scale").unwrap()).unwrap();
                let ticks = scale
                    .ticks(
                        number(state.get("count").unwrap()) as usize as f64,
                        &mut Budget::new(100_000, 1000),
                    )
                    .unwrap();
                if Value::Array(ticks) != *state.get("ticks").unwrap() {
                    failures.push(format!(
                        "{}/{}",
                        text(case.get("name").unwrap()),
                        text(state.get("name").unwrap())
                    ));
                }
            }
        }
        assert!(failures.is_empty(), "log tick mismatches: {failures:?}");
    }

    #[test]
    fn sparse_log_ticks_charge_enumeration_and_fallback_before_publication() {
        let scale = Scale::new(&parse(
            r#"{"type":"log","domain":[1.05,1.85],"range":[0,100]}"#,
        ))
        .unwrap();
        let mut budget = Budget::new(1000, 8);
        assert_eq!(scale.ticks(10., &mut budget).unwrap().len(), 8);
        let charged = 1000 - budget.remaining;
        assert!(charged > 8);
        assert!(scale.ticks(10., &mut Budget::new(charged, 8)).is_ok());
        assert!(
            scale
                .ticks(10., &mut Budget::new(charged - 1, 8))
                .unwrap_err()
                .contains("operation limit")
        );
        assert!(
            scale
                .ticks(10., &mut Budget::new(1000, 7))
                .unwrap_err()
                .contains("item limit")
        );
        assert_eq!(Value::Array(scale.domain), parse("[1.05,1.85]"));
    }
    #[test]
    fn inverse_respects_piecewise_ranges_and_continuous_padding() {
        let mut budget = Budget::new(1_000_000, 100_000);
        let s = Scale::new(&parse(
            r#"{"domain":[0,10,20],"range":[0,100,150],"zero":false}"#,
        ))
        .unwrap();
        assert_eq!(s.invert(125., &mut budget).unwrap(), 15.);
        let s = Scale::new(&parse(r#"{"domain":[0,100],"range":[0,200],"padding":10}"#)).unwrap();
        assert!((s.map(&R::Number(0.), &mut budget).unwrap().number() - 10.).abs() < 1e-10);
        assert!((s.map(&R::Number(100.), &mut budget).unwrap().number() - 190.).abs() < 1e-10);
        let s = Scale::new(&parse(r#"{"domain":[0,10],"range":[0,100],"unknown":5}"#)).unwrap();
        assert_eq!(s.map(&R::Null, &mut budget).unwrap(), R::Number(5.));
    }
    #[test]
    fn logarithmic_transform_uses_the_domain_sign() {
        for (domain, invalid, valid) in [
            ("[1,100]", -10., 10.),
            ("[100,1]", -10., 10.),
            ("[-100,-1]", 10., -10.),
            ("[-1,-100]", 10., -10.),
        ] {
            let scale = Scale::new(&parse(&format!(
                r#"{{"type":"log","domain":{domain},"range":[0,100]}}"#
            )))
            .unwrap();
            assert!(
                scale
                    .map(&R::Number(invalid), &mut Budget::new(1000, 100))
                    .unwrap()
                    .number()
                    .is_nan(),
                "{domain}"
            );
            assert_eq!(
                scale
                    .map(&R::Number(valid), &mut Budget::new(1000, 100))
                    .unwrap()
                    .number(),
                50.,
                "{domain}"
            );
        }
    }
    #[test]
    fn logarithmic_domain_sign_coercion_is_charged_once_before_mapping() {
        for nested in [false, true] {
            for colors in [false, true] {
                let make = |padding: usize| {
                    let value = string(&format!("{}-100", " ".repeat(padding)));
                    let first = if nested {
                        Value::Array(vec![value])
                    } else {
                        value
                    };
                    let range = if colors {
                        parse(r##"["#000000","#888888","#ffffff"]"##)
                    } else {
                        parse("[0,50,100]")
                    };
                    let scale = Scale::new(&crate::value::object([
                        ("type".into(), string("log")),
                        (
                            "domain".into(),
                            Value::Array(vec![
                                first.clone(),
                                Value::Number(-10.),
                                Value::Number(-1.),
                            ]),
                        ),
                        ("range".into(), range),
                    ]))
                    .unwrap();
                    (scale, first)
                };
                let (short, first) = make(0);
                let (long, long_first) = make(4096);
                let work = |value: &Value| {
                    let mut budget = Budget::new(1_000_000, 1000);
                    value_work(value, &mut budget, 0).unwrap();
                    1_000_000 - budget.remaining
                };
                for invert in [false, true] {
                    if colors && invert {
                        continue;
                    }
                    let run = |scale: &Scale, budget: &mut Budget| {
                        if invert {
                            scale.invert(75., budget).map(R::Number)
                        } else {
                            scale.map(&R::Number(-2.), budget)
                        }
                    };
                    let mut small = Budget::new(1_000_000, 1000);
                    let expected = run(&short, &mut small).unwrap();
                    let mut large = Budget::new(1_000_000, 1000);
                    assert_eq!(run(&long, &mut large).unwrap(), expected);
                    let used = 1_000_000 - large.remaining;
                    assert_eq!(
                        small.remaining - large.remaining,
                        work(&long_first) - work(&first)
                    );
                    assert!(
                        run(&long, &mut Budget::new(used - 1, 1000))
                            .unwrap_err()
                            .contains("operation limit")
                    );
                    assert_eq!(run(&long, &mut Budget::new(used, 1000)).unwrap(), expected);
                }
            }
        }
    }
    #[test]
    fn transformed_domain_selection_matches_recorded_reference() {
        let Value::Array(cases) = parse(include_str!("../test/scale-ordering-reference.json"))
        else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let scale = Scale::new(case.get("scale").unwrap()).unwrap();
            let Value::Array(samples) = case.get("samples").unwrap() else {
                panic!()
            };
            for sample in samples {
                let Value::Array(pair) = sample else { panic!() };
                let input = pair[0]
                    .get("number")
                    .map_or_else(|| number(&pair[0]), number);
                let expected = pair[1]
                    .get("number")
                    .map_or_else(|| number(&pair[1]), number);
                let R::Number(actual) = scale
                    .map(&R::Number(input), &mut Budget::new(100_000, 1000))
                    .unwrap()
                else {
                    panic!("continuous result must be Number")
                };
                let exact =
                    actual.to_bits() == expected.to_bits() || actual.is_nan() && expected.is_nan();
                if !exact {
                    eprintln!(
                        "ordering numeric {} input={:016x} expected={:016x} actual={:016x}",
                        text(case.get("id").unwrap()),
                        input.to_bits(),
                        expected.to_bits(),
                        actual.to_bits()
                    );
                }
                if !exact {
                    failures.push((text(case.get("id").unwrap()), input, expected, actual));
                }
            }
        }
        assert!(failures.is_empty(), "{failures:?}");
    }

    #[test]
    fn transformed_domain_selection_keeps_exact_zero_cancellation() {
        for kind in ["pow", "sqrt"] {
            let scale = Scale::new(&parse(&format!(r#"{{"type":"{kind}","domain":[1,9],"range":[-100,-20],"zero":false,"exponent":-1}}"#))).unwrap();
            let actual = scale
                .map(&R::Number(-9.), &mut Budget::new(1000, 100))
                .unwrap()
                .number();
            assert_eq!(actual.to_bits(), 0_f64.to_bits(), "{kind}");
        }
    }
    #[test]
    fn transformed_domain_bisect_keeps_nan_endpoint_and_query_order() {
        for reversed in [false, true] {
            let mut scale = Scale::new(&parse(
                r#"{"domain":[0,1,2,3],"range":[0,10,20,30],"zero":false}"#,
            ))
            .unwrap();
            scale.domain[2] = Value::Number(f64::NAN);
            if reversed {
                scale.domain.reverse();
                scale.range.reverse();
            }
            assert_eq!(
                scale
                    .map(&R::Number(0.5), &mut Budget::new(1000, 100))
                    .unwrap()
                    .number(),
                5.
            );
        }
        let scale = Scale::new(&parse(
            r#"{"type":"log","domain":[1,2,2],"range":[0,10,20]}"#,
        ))
        .unwrap();
        assert_eq!(
            scale
                .map(&R::Number(-1.), &mut Budget::new(1000, 100))
                .unwrap()
                .number(),
            15.
        );
    }

    #[test]
    fn transformed_domain_clamp_preserves_javascript_zero_sign() {
        for clamp in [false, true] {
            let scale = Scale::new(&parse(&format!(
                r#"{{"domain":[0,1],"range":[-0,-1],"clamp":{clamp}}}"#
            )))
            .unwrap();
            let actual = scale
                .map(&R::Number(-0.), &mut Budget::new(1000, 100))
                .unwrap()
                .number();
            assert_eq!(
                actual.to_bits(),
                if clamp {
                    (-0_f64).to_bits()
                } else {
                    0_f64.to_bits()
                }
            );
        }
    }
    #[test]
    fn diverging_map_matches_recorded_middle_based_arithmetic() {
        let fixture = parse(include_str!("../test/diverging-map-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let spec = crate::value::object([(
                "scales".into(),
                Value::Array(vec![case.get("scale").unwrap().clone()]),
            )]);
            let context = crate::prepare::prepare(
                &spec,
                &Value::Null,
                &Default::default(),
                &mut Budget::new(1_000_000, 10_000),
            )
            .unwrap();
            let scale = &context.scales["s"];
            let Value::Array(samples) = case.get("samples").unwrap() else {
                panic!()
            };
            for sample in samples {
                let Value::Array(pair) = sample else { panic!() };
                let actual = scale
                    .map(
                        &R::Number(number(&pair[0])),
                        &mut Budget::new(100_000, 1000),
                    )
                    .unwrap()
                    .into_value(&mut Budget::new(100_000, 1000), 0)
                    .unwrap();
                if actual != pair[1] {
                    failures.push((
                        text(case.get("id").unwrap()),
                        number(&pair[0]),
                        actual,
                        pair[1].clone(),
                    ));
                }
            }
        }
        assert!(failures.is_empty(), "{failures:?}");
    }

    #[test]
    fn diverging_map_keeps_exact_budget_boundaries_and_recovery() {
        let fixture = parse(include_str!("../test/diverging-map-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        for case in cases {
            let spec = crate::value::object([(
                "scales".into(),
                Value::Array(vec![case.get("scale").unwrap().clone()]),
            )]);
            let context = crate::prepare::prepare(
                &spec,
                &Value::Null,
                &Default::default(),
                &mut Budget::new(1_000_000, 10_000),
            )
            .unwrap();
            let scale = &context.scales["s"];
            let previous = scale.clone();
            let Value::Array(samples) = case.get("samples").unwrap() else {
                panic!()
            };
            for sample in samples {
                let Value::Array(pair) = sample else { panic!() };
                for array in [false, true] {
                    let input = R::Number(number(&pair[0]));
                    let input = if array { R::array(vec![input]) } else { input };
                    // Array coercion prepays two pending steps per entry plus its leave step.
                    let items = if array { 3 } else { 0 };
                    let mut measured = Budget::new(100_000, items);
                    let actual = scale.map(&input, &mut measured).unwrap();
                    let used = 100_000 - measured.remaining;
                    assert!(
                        scale
                            .map(&input, &mut Budget::new(used - 1, items))
                            .unwrap_err()
                            .contains("operation limit")
                    );
                    if array {
                        assert!(
                            scale
                                .map(&input, &mut Budget::new(used, items - 1))
                                .unwrap_err()
                                .contains("item limit")
                        );
                    }
                    assert_eq!(
                        scale.map(&input, &mut Budget::new(used, items)).unwrap(),
                        actual
                    );
                    assert_eq!(scale, &previous);
                }
            }
        }
    }

    #[test]
    fn color_constant_channels_match_recorded_extrapolation() {
        let fixture = parse(include_str!("../test/color-constant-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let spec = crate::value::object([(
                "scales".into(),
                Value::Array(vec![case.get("scale").unwrap().clone()]),
            )]);
            let context = crate::prepare::prepare(
                &spec,
                &Value::Null,
                &Default::default(),
                &mut Budget::new(1_000_000, 10_000),
            )
            .unwrap();
            let scale = &context.scales["s"];
            let Value::Array(samples) = case.get("samples").unwrap() else {
                panic!()
            };
            for (index, sample) in samples.iter().enumerate() {
                let raw = sample.get("input").unwrap();
                let input = if let Some(tag) = raw.get("$number") {
                    match text(tag).as_str() {
                        "Infinity" => f64::INFINITY,
                        "-Infinity" => f64::NEG_INFINITY,
                        "NaN" => f64::NAN,
                        _ => panic!(),
                    }
                } else {
                    number(raw)
                };
                let actual = scale
                    .map(&R::Number(input), &mut Budget::new(100_000, 1000))
                    .unwrap();
                let expected = sample.get("expected").unwrap();
                let exact = if expected.get("$undefined").is_some() {
                    matches!(actual, R::Undefined)
                } else if let Some(tag) = expected.get("$number") {
                    match (text(tag).as_str(), &actual) {
                        ("NaN", R::Number(value)) => value.is_nan(),
                        ("Infinity", R::Number(value)) => *value == f64::INFINITY,
                        ("-Infinity", R::Number(value)) => *value == f64::NEG_INFINITY,
                        _ => false,
                    }
                } else {
                    actual
                        .clone()
                        .into_value(&mut Budget::new(100_000, 1000), 0)
                        .unwrap()
                        == *expected
                };
                if !exact {
                    failures.push((
                        text(case.get("id").unwrap()),
                        index,
                        format!("{actual:?}"),
                        expected.clone(),
                    ));
                }
                let before = scale.clone();
                for array in [false, true] {
                    let input = if array {
                        R::array(vec![R::Number(input)])
                    } else {
                        R::Number(input)
                    };
                    let items = if array { 3 } else { 0 };
                    let mut measured = Budget::new(100_000, items);
                    let mapped = scale.map(&input, &mut measured).unwrap();
                    let used = 100_000 - measured.remaining;
                    assert!(
                        scale
                            .map(&input, &mut Budget::new(used - 1, items))
                            .unwrap_err()
                            .contains("operation limit")
                    );
                    if array {
                        assert!(
                            scale
                                .map(&input, &mut Budget::new(used, items - 1))
                                .unwrap_err()
                                .contains("item limit")
                        );
                    }
                    let recovered = scale.map(&input, &mut Budget::new(used, items)).unwrap();
                    assert!(
                        recovered == mapped
                            || matches!((&recovered, &mapped), (R::Number(a), R::Number(b)) if a.is_nan() && b.is_nan())
                    );
                    assert_eq!(scale, &before);
                }
            }
        }
        assert!(failures.is_empty(), "{failures:?}");
    }
}
