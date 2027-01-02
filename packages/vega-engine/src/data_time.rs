use super::fields::Field;
use super::*;
use crate::expression::date::{Parts, civil, iso_week, offset, parts};
const DAY: f64 = 86_400_000.;
const UNITS: [&str; 12] = [
    "year",
    "quarter",
    "month",
    "week",
    "isoweek",
    "date",
    "day",
    "dayofyear",
    "hours",
    "minutes",
    "seconds",
    "milliseconds",
];
fn calendar_units(last: &str) -> Vec<String> {
    let all = [
        "year",
        "month",
        "date",
        "hours",
        "minutes",
        "seconds",
        "milliseconds",
    ];
    let n = all.iter().position(|&v| v == last).unwrap() + 1;
    all[..n].iter().map(|s| (*s).into()).collect()
}
fn infer(
    rows: &[R],
    field: &Field,
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<(Vec<String>, i64)> {
    let mut dates = Vec::with_capacity(rows.len());
    for row in rows {
        budget.charge(32)?;
        let v = field.read(row, context, budget)?;
        let value = if matches!(v, R::String(_)) {
            context.evaluate("toDate(datum)", &v, budget)?.number()
        } else {
            v.number()
        };
        dates.push(parts(value).ok_or("Invalid date for timeunit inference")?);
    }
    let same_weekday = dates.first().is_none_or(|first| {
        dates
            .iter()
            .all(|p| (p.days - first.days).rem_euclid(7) == 0)
    });
    let grains = [
        ("milliseconds", 1, true, false),
        ("seconds", 1, dates.iter().all(|p| p.ms == 0), false),
        ("minutes", 1, dates.iter().all(|p| p.s == 0), false),
        ("minutes", 5, dates.iter().all(|p| p.min % 5 == 0), false),
        ("minutes", 10, dates.iter().all(|p| p.min % 10 == 0), false),
        ("hours", 1, dates.iter().all(|p| p.min == 0), false),
        ("date", 1, dates.iter().all(|p| p.h == 0), false),
        ("week", 1, same_weekday, true),
        ("month", 1, dates.iter().all(|p| p.d == 1), false),
        ("month", 3, dates.iter().all(|p| p.m % 3 == 0), false),
        ("year", 1, dates.iter().all(|p| p.m == 0), false),
        ("year", 10, dates.iter().all(|p| p.y % 10 == 0), false),
        ("year", 1, false, false),
    ];
    let first = grains.iter().position(|g| !g.2).unwrap();
    let required = grains.iter().position(|g| !g.2 && !g.3).unwrap();
    let at = if required > first + 1 {
        required
    } else {
        first
    } - 1;
    let (unit, step, _, _) = grains[at];
    Ok((
        if unit == "week" {
            vec!["year".into(), "week".into()]
        } else {
            calendar_units(unit)
        },
        step,
    ))
}
fn automatic(
    rows: &[R],
    field: &Field,
    op: &Value,
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<(Vec<String>, i64)> {
    let mut range = [f64::INFINITY, f64::NEG_INFINITY];
    if let Some(Value::Array(values)) = op.get("extent") {
        if values.len() != 2 {
            return Err("Timeunit extent needs two values".into());
        }
        range = [number(&values[0]), number(&values[1])];
    } else {
        for row in rows {
            let v = field.read(row, context, budget)?;
            if !matches!(v, R::Null | R::Undefined) {
                let v = v.number();
                if v.is_finite() {
                    range[0] = range[0].min(v);
                    range[1] = range[1].max(v);
                }
            }
        }
    }
    if range.iter().any(|v| !v.is_finite()) {
        return Ok((calendar_units("milliseconds"), 1));
    }
    let count = op
        .get("maxbins")
        .map(number)
        .filter(|v| *v != 0.)
        .unwrap_or(40.);
    if !count.is_finite() || count <= 0. {
        return Err("Timeunit maxbins must be positive".into());
    }
    let intervals = [
        ("seconds", 1, 1000.),
        ("seconds", 5, 5000.),
        ("seconds", 15, 15000.),
        ("seconds", 30, 30000.),
        ("minutes", 1, 60000.),
        ("minutes", 5, 300000.),
        ("minutes", 15, 900000.),
        ("minutes", 30, 1800000.),
        ("hours", 1, 3600000.),
        ("hours", 3, 10800000.),
        ("hours", 6, 21600000.),
        ("hours", 12, 43200000.),
        ("date", 1, DAY),
        ("week", 1, 7. * DAY),
        ("month", 1, 30. * DAY),
        ("month", 3, 90. * DAY),
        ("year", 1, 365. * DAY),
    ];
    let target = (range[1] - range[0]).abs() / count;
    let index = intervals.partition_point(|entry| entry.2 <= target);
    if index == 0 {
        return Ok((
            calendar_units("milliseconds"),
            crate::scale::tick_step(range[0], range[1], count as usize as f64).max(1.) as i64,
        ));
    }
    if index == intervals.len() {
        return Ok((
            calendar_units("year"),
            crate::scale::tick_step(
                range[0] / (365. * DAY),
                range[1] / (365. * DAY),
                count as usize as f64,
            )
            .max(1.) as i64,
        ));
    }
    let index = if target / intervals[index - 1].2 < intervals[index].2 / target {
        index - 1
    } else {
        index
    };
    let (unit, step, _) = intervals[index];
    Ok((
        if unit == "week" {
            vec!["year".into(), "week".into()]
        } else {
            calendar_units(unit)
        },
        step,
    ))
}
fn floor(p: Parts, units: &[String], step: i64) -> f64 {
    let has = |unit: &str| units.iter().any(|v| v == unit);
    let last = units.last().unwrap().as_str();
    let bin = |unit: &str, value: i64, phase: i64| {
        if last == unit {
            phase + (value - phase).div_euclid(step) * step
        } else {
            value
        }
    };
    let (isoyear, isoweek) = iso_week(p);
    let year = if has("year") {
        bin("year", if has("isoweek") { isoyear } else { p.y }, 0)
    } else if has("isoweek") {
        2015
    } else {
        2012
    };
    let month = if has("month") {
        bin("month", p.m, 0)
    } else if has("quarter") {
        bin("quarter", p.m / 3, 0) * 3
    } else {
        0
    };
    let weekday = (p.days + 4).rem_euclid(7);
    let ordinal = p.days - civil(p.y, 0, 1) + 1;
    let week = (ordinal + 6 - weekday) / 7;
    let first = (civil(year, 0, 1) + 4).rem_euclid(7);
    let weekday_date = |week: i64, day: i64| day + week * 7 - (first + 6) % 7;
    let isobase = civil(year, 0, 4) - (civil(year, 0, 4) + 3).rem_euclid(7) - civil(year, 0, 1) + 1;
    let day = if has("week") && has("day") {
        bin("day", weekday_date(week, weekday), 1)
    } else if has("isoweek") && has("day") {
        bin("day", isobase + (isoweek - 1) * 7 + (weekday + 6) % 7, 1)
    } else if has("week") {
        weekday_date(bin("week", week, 1), 0)
    } else if has("isoweek") {
        isobase + (bin("isoweek", isoweek, 1) - 1) * 7
    } else if has("day") {
        bin("day", weekday_date(1, weekday), 1)
    } else if has("date") {
        bin("date", p.d, 1)
    } else if has("dayofyear") {
        bin("dayofyear", ordinal, 1)
    } else {
        1
    };
    let mut result = civil(year, month, day) as f64 * DAY;
    for (unit, value, duration) in [
        ("hours", p.h, 3600000.),
        ("minutes", p.min, 60000.),
        ("seconds", p.s, 1000.),
        ("milliseconds", p.ms, 1.),
    ] {
        if has(unit) {
            result += bin(unit, value, 0) as f64 * duration;
        }
    }
    if result.abs() > 8.64e15 {
        f64::NAN
    } else {
        result
    }
}
pub(super) fn transform(
    rows: &mut [R],
    op: &Value,
    context: &mut RenderContext,
    budget: &mut Budget,
) -> Result<()> {
    budget.charge(rows.len().saturating_mul(32))?;
    budget.items(rows.len())?;
    let field = Field::resolve(
        op.get("field").ok_or("Timeunit requires a field")?,
        context,
        budget,
    )?;
    let (mut units, step) = if truthy(get(op, "inferUnits")) {
        infer(rows, &field, context, budget)?
    } else if op.get("units").is_some() {
        let step = op
            .get("step")
            .map(number)
            .filter(|v| *v != 0.)
            .unwrap_or(1.);
        if !step.is_finite() || step < 1. || step > 1e9 || step.fract() != 0. {
            return Err("Timeunit step must be a positive integer".into());
        }
        (names(get(op, "units")), step as i64)
    } else {
        automatic(rows, &field, op, context, budget)?
    };
    if units.is_empty() || units.iter().any(|u| !UNITS.contains(&u.as_str())) {
        return Err("Invalid or missing time unit".into());
    }
    let has = |u: &str| units.iter().any(|v| v == u);
    let groups = usize::from(has("week") || has("isoweek") || has("day"))
        + usize::from(has("quarter") || has("month") || has("date"))
        + usize::from(has("dayofyear"));
    if groups > 1 || (has("week") && has("isoweek")) {
        return Err("Incompatible time units".into());
    }
    units.sort_by_key(|u| UNITS.iter().position(|v| *v == u).unwrap());
    if let Some(timezone) = op.get("timezone")
        && !matches!(text(timezone).as_str(), "local" | "utc")
    {
        return Err("Invalid timeunit timezone".into());
    }
    let output = as_names(op, &["unit0", "unit1"]);
    let interval = !matches!(get(op, "interval"), Value::Bool(false));
    let last = units.last().unwrap().as_str();
    let offset_unit = match last {
        "hours" => "hour",
        "minutes" => "minute",
        "seconds" => "second",
        "milliseconds" => "millisecond",
        "dayofyear" => "day",
        "isoweek" => "week",
        v => v,
    };
    let mut extent = [f64::INFINITY, f64::NEG_INFINITY];
    for row in rows {
        budget.charge(units.len() + 32)?;
        let value = field.read(row, context, budget)?;
        if matches!(value, R::Null | R::Undefined) {
            row.set_field(output_name(&output, 0)?, R::Null, budget)?;
            if interval {
                row.set_field(output_name(&output, 1)?, R::Null, budget)?;
            }
            continue;
        }
        let start = parts(value.number())
            .map(|p| floor(p, &units, step))
            .unwrap_or(f64::NAN);
        let stop = if interval {
            offset(offset_unit, start, step as f64)?
        } else {
            start
        };
        row.set_field(
            output_name(&output, 0)?,
            R::Date(Rc::new(std::cell::Cell::new(start))),
            budget,
        )?;
        if interval {
            row.set_field(
                output_name(&output, 1)?,
                R::Date(Rc::new(std::cell::Cell::new(stop))),
                budget,
            )?;
        }
        if !start.is_nan() {
            extent[0] = extent[0].min(start);
        }
        if !stop.is_nan() {
            extent[1] = extent[1].max(stop);
        }
    }
    if let Some(Value::String(_)) = op.get("signal") {
        context.signals.insert(
            text(get(op, "signal")),
            R::object([
                ("unit".into(), R::string(last)),
                (
                    "units".into(),
                    R::array(units.iter().map(R::string).collect()),
                ),
                ("step".into(), R::Number(step as f64)),
                (
                    "start".into(),
                    R::Date(Rc::new(std::cell::Cell::new(extent[0]))),
                ),
                (
                    "stop".into(),
                    R::Date(Rc::new(std::cell::Cell::new(extent[1]))),
                ),
            ]),
        );
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn timeunit_preserves_tuple_identity_and_emits_dates() {
        let row = R::object([(
            "t".into(),
            R::Date(Rc::new(std::cell::Cell::new(1704240000000.))),
        )]);
        let op = mcp_protocol_rust::json::parse(
            br#"{"type":"timeunit","field":"t","units":["year","month"]}"#,
            Default::default(),
        )
        .unwrap();
        let mut rows = vec![row.clone()];
        transform(
            &mut rows,
            &op,
            &mut RenderContext::default(),
            &mut Budget::new(10000, 100),
        )
        .unwrap();
        assert_eq!(rows[0], row);
        assert!(matches!(row.field("unit0"), R::Date(_)));
        assert_eq!(row.field("unit0").number(), 1704067200000.);
    }
    #[test]
    fn fractional_tick_migration_preserves_timeunit_count_admission() {
        let field = Field::resolve(
            &Value::String("t".encode_utf16().collect()),
            &RenderContext::default(),
            &mut Budget::new(1000, 100),
        )
        .unwrap();
        for (extent, count, expected) in [(10., 3.5, 5), (10., 0.5, 1), (10. * 365. * DAY, 3.5, 5)]
        {
            let op = crate::value::object([
                (
                    "extent".into(),
                    Value::Array(vec![Value::Number(0.), Value::Number(extent)]),
                ),
                ("maxbins".into(), Value::Number(count)),
            ]);
            let (units, step) = automatic(
                &[],
                &field,
                &op,
                &RenderContext::default(),
                &mut Budget::new(1000, 100),
            )
            .unwrap();
            assert_eq!(step, expected);
            assert_eq!(
                units.last().unwrap(),
                if extent < 1000. {
                    "milliseconds"
                } else {
                    "year"
                }
            );
        }
    }

    #[test]
    fn timeunits_match_recorded_utc_reference_rows() {
        let Value::Array(fixtures) = mcp_protocol_rust::json::parse(
            include_bytes!("../test/timeunit-reference.json"),
            Default::default(),
        )
        .unwrap() else {
            panic!()
        };
        for fixture in fixtures {
            let Value::Array(rows) = get(&fixture, "rows").clone() else {
                panic!()
            };
            let Value::Array(ops) = get(&fixture, "transform") else {
                panic!()
            };
            let actual = super::super::transform(
                rows.iter()
                    .map(|v| R::from_value(v, &mut Budget::new(1000000, 10000), 0).unwrap())
                    .collect(),
                ops,
                &mut RenderContext::default(),
                &mut Budget::new(1000000, 10000),
            )
            .unwrap_or_else(|e| panic!("{}: {e}", text(get(&fixture, "name"))));
            assert_eq!(
                mcp_protocol_rust::json::stringify(
                    &R::array(actual)
                        .into_value(&mut Budget::new(1000000, 10000), 0)
                        .unwrap()
                ),
                mcp_protocol_rust::json::stringify(get(&fixture, "expected")),
                "{}",
                text(get(&fixture, "name"))
            );
        }
    }
    #[test]
    fn timeunit_rejects_incompatible_units_and_spends_operation_budget() {
        for units in [
            r#"["week","month"]"#,
            r#"["isoweek","week"]"#,
            r#"["bogus"]"#,
            r#"[]"#,
        ] {
            let op = mcp_protocol_rust::json::parse(
                format!(r#"{{"type":"timeunit","field":"t","units":{units}}}"#).as_bytes(),
                Default::default(),
            )
            .unwrap();
            assert!(
                super::super::transform(
                    vec![R::object([("t".into(), R::Number(0.))])],
                    &[op],
                    &mut RenderContext::default(),
                    &mut Budget::new(100, 100)
                )
                .is_err()
            );
        }
    }
}

#[cfg(test)]
mod descriptor_tests {
    use super::*;
    #[test]
    fn descriptor_resolution_keeps_lexical_field_owner_and_bounds_expression_work() {
        let parse = |source: &str| {
            mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap()
        };
        let mut budget = Budget::new(100000, 1000);
        let mut root = RenderContext::default();
        root.signals.insert("field".into(), R::string("a"));
        crate::data::register_fields(
            &parse(r#"{"data":[{"transform":[{"type":"timeunit","field":{"signal":"field"}}]}]}"#),
            &root,
            &mut budget,
        )
        .unwrap();
        crate::data::resolve_fields(&root, &mut budget).unwrap();
        let mut child = root.clone();
        child.scope = "$/child".into();
        child.signals.insert("field".into(), R::string("b"));
        let row = R::object([
            ("a".into(), R::Number(1577836800000.)),
            ("b".into(), R::Number(1609459200000.)),
        ]);
        let output = crate::data::transform(
            vec![row.clone()],
            &[parse(
                r#"{"type":"timeunit","field":{"signal":"field"},"units":["year"]}"#,
            )],
            &mut child,
            &mut budget,
        )
        .unwrap();
        assert_eq!(output[0], row);
        assert_eq!(row.field("unit0").number(), 1577836800000.);
        let row = R::object([]);
        let op =
            parse(r#"{"type":"timeunit","field":{"expr":"sequence(0,10000)"},"units":["year"]}"#);
        assert!(
            crate::data::transform(
                vec![row.clone()],
                &[op],
                &mut RenderContext::default(),
                &mut Budget::new(100000, 100)
            )
            .unwrap_err()
            .contains("limit")
        );
        assert_eq!(row.get("unit0"), None);
        let missing = parse(r#"{"type":"timeunit","units":["year"]}"#);
        assert!(
            transform(
                &mut [row],
                &missing,
                &mut RenderContext::default(),
                &mut budget
            )
            .unwrap_err()
            .contains("requires a field")
        );
    }
    #[test]
    fn timeunit_field_descriptors_match_reference_and_retain_tuples_across_signal_updates() {
        let Value::Array(cases) = mcp_protocol_rust::json::parse(
            include_bytes!("../test/timeunit-field-descriptors-reference.json"),
            Default::default(),
        )
        .unwrap() else {
            panic!()
        };
        for case in cases {
            let name = text(case.get("name").unwrap());
            let spec = case.get("spec").unwrap();
            let mut budget = Budget::new(1000000, 10000);
            let mut context =
                crate::prepare::prepare(spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
            let original = context.datasets["table"].clone();
            let ids = original
                .iter()
                .map(|row| context.graph.borrow().tuple_id(row))
                .collect::<Vec<_>>();
            let Value::Array(steps) = case.get("steps").unwrap() else {
                panic!()
            };
            for step in steps {
                let Value::Object(signals) = step.get("signals").unwrap() else {
                    panic!()
                };
                for (key, value) in signals {
                    let key = String::from_utf16_lossy(key);
                    let value = R::from_value(value, &mut budget, 0).unwrap();
                    context.signals.insert(key.clone(), value.clone());
                    context
                        .state
                        .as_ref()
                        .unwrap()
                        .borrow_mut()
                        .signals
                        .get_mut("$")
                        .unwrap()
                        .insert(key, value);
                }
                crate::prepare::refresh(&mut context, spec, &mut budget).unwrap();
                let rows = &context.datasets["table"];
                assert_eq!(*rows, original, "{name}: tuple identity");
                assert_eq!(
                    rows.iter()
                        .map(|row| context.graph.borrow().tuple_id(row))
                        .collect::<Vec<_>>(),
                    ids
                );
                let actual = R::array(rows.clone()).into_value(&mut budget, 0).unwrap();
                assert_eq!(
                    mcp_protocol_rust::json::stringify(&actual),
                    mcp_protocol_rust::json::stringify(step.get("rows").unwrap()),
                    "{name}: {step:?}"
                );
                let date_fields = Value::Array(
                    rows.iter()
                        .map(|row| {
                            Value::Array(
                                row.enumerable_fields(&mut budget)
                                    .unwrap()
                                    .into_iter()
                                    .filter(|(_, value)| matches!(value, R::Date(_)))
                                    .map(|(key, _)| Value::String(key))
                                    .collect(),
                            )
                        })
                        .collect(),
                );
                assert_eq!(
                    date_fields,
                    *step.get("dateFields").unwrap(),
                    "{name}: Date types"
                );
                let bin = context.signals["tbin"]
                    .clone()
                    .into_value(&mut budget, 0)
                    .unwrap();
                assert_eq!(bin, *step.get("bin").unwrap(), "{name}: bin metadata");
            }
        }
    }
    #[test]
    fn bar_time_expression_produces_six_counted_bins() {
        let spec=mcp_protocol_rust::json::parse(br#"{"signals":[{"name":"units","value":["day"]}],"data":[{"name":"table","values":[{"d":0},{"d":0},{"d":1},{"d":1},{"d":1},{"d":1},{"d":2},{"d":2},{"d":2},{"d":2},{"d":2},{"d":4},{"d":4},{"d":4},{"d":4},{"d":4},{"d":4},{"d":5},{"d":5},{"d":5},{"d":5},{"d":5},{"d":6},{"d":6},{"d":6}],"transform":[{"type":"timeunit","field":{"expr":"datetime(2012,0,datum.d+1)"},"units":{"signal":"units"},"signal":"tbin"},{"type":"aggregate","groupby":["unit0"]}]}]}"#,Default::default()).unwrap();
        let mut budget = Budget::new(1000000, 10000);
        let context =
            crate::prepare::prepare(&spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
        let actual = context.datasets["table"]
            .iter()
            .map(|row| (row.field("unit0").number(), row.field("count").number()))
            .collect::<Vec<_>>();
        assert_eq!(
            actual,
            vec![
                (1325376000000., 2.),
                (1325462400000., 4.),
                (1325548800000., 5.),
                (1325721600000., 6.),
                (1325808000000., 5.),
                (1325894400000., 3.)
            ]
        );
    }
}
