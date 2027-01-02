use super::{Result, RuntimeValue as R};
use crate::Budget;
use std::{cell::RefCell, rc::Rc};

/// A closed, first-party callable. Descriptors never contain executable source.
#[derive(Clone, Debug, PartialEq)]
pub struct BinDescriptor {
    pub(crate) field: String,
    pub(crate) start: f64,
    pub(crate) stop: f64,
    pub(crate) step: f64,
}
#[derive(Clone, Debug, PartialEq)]
pub enum Descriptor {
    Bin(BinDescriptor),
    SelectionField(Vec<Vec<u16>>),
}
#[derive(Debug)]
pub struct Accessor {
    pub(crate) descriptor: Descriptor,
    pub(crate) selection: std::cell::Cell<bool>,
    pub(crate) fields: RefCell<Vec<(Vec<u16>, R)>>,
}
impl BinDescriptor {
    pub(crate) fn new(
        field: String,
        start: f64,
        stop: f64,
        step: f64,
        budget: &mut Budget,
    ) -> Result<Self> {
        budget.charge(field.len() + 1)?;
        if !start.is_finite()
            || !stop.is_finite()
            || !step.is_finite()
            || step <= 0.
            || stop <= start
        {
            return Err("Invalid bin accessor descriptor".into());
        }
        Ok(Self {
            field,
            start,
            stop,
            step,
        })
    }
    pub(crate) fn lower(&self, datum: &R, budget: &mut Budget) -> Result<R> {
        budget.charge(self.field.len() + 1)?;
        let mut value = datum.clone();
        for key in crate::value::field_keys(&self.field) {
            if matches!(value, R::Null | R::Undefined) {
                return Err("Cannot access property of null or undefined".into());
            }
            budget.charge(
                key.len()
                    + match &value {
                        R::Object(v) => v.borrow().len(),
                        R::Array(v) => v.borrow().fields.len(),
                        R::Accessor(v) => v.fields.borrow().len(),
                        _ => 1,
                    },
            )?;
            value = value.get(&key).unwrap_or(R::Undefined);
        }
        if matches!(value, R::Null | R::Undefined) || matches!(&value,R::String(s) if s.is_empty())
        {
            return Ok(R::Null);
        }
        value.coercion_work(budget)?;
        let n = value.number();
        let tolerance = 1e-14 * self.start.abs().max(self.stop.abs());
        Ok(R::Number(if n.is_nan() {
            f64::NAN
        } else if n < self.start {
            f64::NEG_INFINITY
        } else if n > self.stop + tolerance {
            f64::INFINITY
        } else {
            let bounded = n.min(self.stop - self.step).max(self.start);
            self.start + self.step * (1e-14 + (bounded - self.start) / self.step).floor()
        }))
    }
    pub(crate) fn accessor(self, name: String, metadata: R, budget: &mut Budget) -> Result<R> {
        budget.items(5)?;
        budget.charge(name.len() + self.field.len() + 5)?;
        let fields = vec![
            ("start", R::Number(self.start)),
            ("stop", R::Number(self.stop)),
            ("step", R::Number(self.step)),
            ("fields", metadata),
            ("fname", R::string(name)),
        ]
        .into_iter()
        .map(|(k, v)| (k.encode_utf16().collect(), v))
        .collect();
        Ok(R::Accessor(Rc::new(Accessor {
            descriptor: Descriptor::Bin(self),
            selection: std::cell::Cell::new(false),
            fields: RefCell::new(fields),
        })))
    }
}
impl R {
    pub(crate) fn selection_getter(field: &R, budget: &mut Budget) -> Result<R> {
        budget.charge(match field {
            R::Object(v) => v.borrow().len(),
            R::Array(v) => v.borrow().fields.len(),
            _ => 1,
        })?;
        if let Some(R::Accessor(value)) = field.get("getter")
            && matches!(value.descriptor, Descriptor::SelectionField(_))
            && value.selection.get()
        {
            return Ok(R::Accessor(value));
        }
        let source = field.get("field").unwrap_or(R::Undefined);
        if matches!(source, R::Null | R::Undefined) {
            return Err(format!(
                "Cannot read properties of {} (reading 'length')",
                source.text()
            ));
        }
        let length = source.get("length").unwrap_or(R::Undefined);
        length.coercion_work(budget)?;
        let n = length.number().ceil().max(0.) as usize;
        budget.charge(n)?;
        source.coercion_work(budget)?;
        let text = source.units();
        budget.charge(text.len())?;
        let path = selection_path(&text, n, budget)?;
        let name = if path.len() == 1 {
            R::String(path[0].clone())
        } else {
            source
        };
        budget.items(path.len().saturating_add(3))?;
        let getter = R::Accessor(Rc::new(Accessor {
            descriptor: Descriptor::SelectionField(path),
            selection: std::cell::Cell::new(true),
            fields: RefCell::new(vec![
                (
                    "fields".encode_utf16().collect(),
                    R::array(vec![name.clone()]),
                ),
                ("fname".encode_utf16().collect(), name),
            ]),
        }));
        let mut field = field.clone();
        field.set_field("getter", getter.clone(), budget)?;
        Ok(getter)
    }
    pub fn invoke(&self, args: &[R], budget: &mut Budget) -> Result<R> {
        budget.charge(1)?;
        match self {
            Self::Accessor(value) => match &value.descriptor {
                Descriptor::Bin(value) => {
                    value.lower(args.first().unwrap_or(&R::Undefined), budget)
                }
                Descriptor::SelectionField(path) => {
                    let mut value = args.first().cloned().unwrap_or(R::Undefined);
                    for key in path {
                        if matches!(value, R::Accessor(_)) {
                            return Ok(R::Undefined);
                        }
                        budget.charge(key.len().saturating_add(match &value {
                            R::Object(v) => v.borrow().len(),
                            R::Array(v) => v.borrow().fields.len(),
                            R::Set(v) => v.borrow().fields.len(),
                            _ => 1,
                        }))?;
                        let key = String::from_utf16_lossy(key);
                        if matches!(value, R::Null | R::Undefined) {
                            return Err(format!(
                                "Cannot read properties of {} (reading '{key}')",
                                value.text()
                            ));
                        }
                        value = value.get(&key).unwrap_or(R::Undefined);
                    }
                    Ok(if matches!(value, R::Accessor(_)) {
                        R::Undefined
                    } else {
                        value
                    })
                }
            },
            _ => Err("Runtime value is not a callable accessor".into()),
        }
    }
}

#[derive(Debug)]
pub(crate) enum AccessPathError {
    Invalid(String),
    Fatal(String),
}

impl From<String> for AccessPathError {
    fn from(error: String) -> Self {
        Self::Fatal(error)
    }
}

impl From<AccessPathError> for String {
    fn from(error: AccessPathError) -> Self {
        match error {
            AccessPathError::Invalid(error) | AccessPathError::Fatal(error) => error,
        }
    }
}

pub(crate) fn selection_path(
    text: &[u16],
    limit: usize,
    budget: &mut Budget,
) -> std::result::Result<Vec<Vec<u16>>, AccessPathError> {
    let mut path = Vec::new();
    let mut segment = Vec::new();
    let mut start = 0;
    let mut quote = None;
    let mut bracket = 0isize;
    let mut index = 0;
    let push = |path: &mut Vec<Vec<u16>>,
                segment: &mut Vec<u16>,
                start: usize,
                end: usize,
                budget: &mut Budget|
     -> Result<()> {
        let slice = &text[start.min(text.len())..end.min(text.len()).max(start.min(text.len()))];
        budget.charge(slice.len())?;
        budget.items(path.len().saturating_add(1))?;
        segment.extend_from_slice(slice);
        path.push(std::mem::take(segment));
        Ok(())
    };
    while index < limit {
        let c = text.get(index).copied();
        if c == Some(92) {
            segment.extend_from_slice(&text[start.min(text.len())..index.min(text.len())]);
            index += 1;
            start = index;
        } else if quote.is_some() && c == quote {
            push(&mut path, &mut segment, start, index, budget)?;
            start = index + 1;
            quote = None;
            bracket = -1;
        } else if quote.is_some() {
        } else if bracket >= 0 && start == bracket as usize && matches!(c, Some(34 | 39)) {
            start = index + 1;
            quote = c;
        } else if c == Some(46) && bracket == 0 {
            if index > start {
                push(&mut path, &mut segment, start, index, budget)?;
            }
            start = index + 1;
        } else if c == Some(91) {
            if index > start {
                push(&mut path, &mut segment, start, index, budget)?;
            }
            start = index + 1;
            bracket = start as isize;
        } else if c == Some(93) {
            if bracket == 0 {
                return Err(AccessPathError::Invalid(format!(
                    "Access path missing open bracket: {}",
                    String::from_utf16_lossy(text)
                )));
            }
            if bracket > 0 {
                push(&mut path, &mut segment, start, index, budget)?;
            }
            bracket = 0;
            start = index + 1;
        }
        index += 1;
    }
    if bracket != 0 {
        return Err(AccessPathError::Invalid(format!(
            "Access path missing closing bracket: {}",
            String::from_utf16_lossy(text)
        )));
    }
    if quote.is_some() {
        return Err(AccessPathError::Invalid(format!(
            "Access path missing closing quote: {}",
            String::from_utf16_lossy(text)
        )));
    }
    if index > start {
        push(
            &mut path,
            &mut segment,
            start,
            index.saturating_add(1),
            budget,
        )?;
    }
    Ok(path)
}

#[cfg(test)]
mod selection_tests {
    use super::*;
    use crate::value::Value;
    fn parse(source: &str) -> Value {
        mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap()
    }
    #[test]
    fn selection_getters_match_recorded_paths_metadata_and_errors() {
        let reference = parse(include_str!("../test/selection-getter-reference.json"));
        let Value::Array(cases) = reference.get("cases").unwrap() else {
            panic!()
        };
        let mut budget = Budget::new(100000, 10000);
        let datum = R::from_value(
            &parse(r#"{"a":{"b":7},"a.b":8,"items":[{"x":9}],"":10,"constructor":11,"a\"b":12}"#),
            &mut budget,
            0,
        )
        .unwrap();
        for case in cases {
            let field = R::from_value(case.get("field").unwrap(), &mut budget, 0).unwrap();
            let descriptor = R::object([("field".into(), field)]);
            let result = R::selection_getter(&descriptor, &mut budget);
            if let Some(error) = case.get("error") {
                assert_eq!(result.unwrap_err(), crate::value::text(error));
                continue;
            }
            let getter = result.unwrap();
            for property in ["fields", "fname", "name", "length"] {
                assert_eq!(
                    &getter
                        .get(property)
                        .unwrap()
                        .into_value(&mut budget, 0)
                        .unwrap(),
                    case.get(property).unwrap(),
                    "{case:?} {property}"
                );
            }
            let value = getter.invoke(std::slice::from_ref(&datum), &mut budget);
            let expected = case.get("value").unwrap();
            if let Some(error) = expected.get("error") {
                assert_eq!(value.unwrap_err(), crate::value::text(error));
            } else if expected.get("datum").is_some() {
                assert_eq!(value.unwrap(), datum);
            } else if expected.get("undefined").is_some() {
                assert_eq!(value.unwrap(), R::Undefined);
            } else {
                assert_eq!(
                    value.unwrap().into_value(&mut budget, 0).unwrap(),
                    *expected
                );
            }
        }
    }
    #[test]
    fn selection_getters_read_typed_value_properties() {
        let mut budget = Budget::new(10000, 1000);
        let pattern = R::Regex(Rc::new(
            super::super::regex::Pattern::compile("ab", "gi", &mut budget).unwrap(),
        ));
        let set = R::intern_set(vec![R::Number(1.), R::Number(2.)], &mut budget).unwrap();
        for (name, datum, expected) in [
            ("source", pattern.clone(), R::string("ab")),
            ("flags", pattern, R::string("gi")),
            ("size", set, R::Number(2.)),
            ("length", R::string("abc"), R::Number(3.)),
        ] {
            let field = R::object([("field".into(), R::string(name))]);
            let getter = R::selection_getter(&field, &mut budget).unwrap();
            assert_eq!(getter.invoke(&[datum], &mut budget).unwrap(), expected);
        }
    }
    #[test]
    fn selection_getter_cache_requires_its_marker_and_keeps_metadata_aliases() {
        let mut budget = Budget::new(100000, 1000);
        let mut field = R::object([("field".into(), R::string("a.b"))]);
        let first = R::selection_getter(&field, &mut budget).unwrap();
        let metadata = first.get("fields").unwrap();
        field
            .set_field("field", R::string("items[0].x"), &mut budget)
            .unwrap();
        assert_eq!(R::selection_getter(&field, &mut budget).unwrap(), first);
        assert_eq!(
            R::selection_getter(&field, &mut budget)
                .unwrap()
                .get("fields"),
            Some(metadata)
        );
        let other = R::object([
            ("field".into(), R::string("other")),
            ("getter".into(), first.clone()),
        ]);
        assert_eq!(R::selection_getter(&other, &mut budget).unwrap(), first);
        let R::Accessor(value) = &first else { panic!() };
        value.selection.set(false);
        let next = R::selection_getter(&field, &mut budget).unwrap();
        assert_ne!(next, first);
        let arbitrary = BinDescriptor::new("x".into(), 0., 1., 1., &mut budget)
            .unwrap()
            .accessor("bin".into(), R::array(vec![]), &mut budget)
            .unwrap();
        field
            .set_field("getter", arbitrary.clone(), &mut budget)
            .unwrap();
        assert_ne!(R::selection_getter(&field, &mut budget).unwrap(), arbitrary);
        let mut plain = R::object([("field".into(), R::string("a"))]);
        let getter = R::selection_getter(&plain, &mut budget).unwrap();
        let nested = R::object([("x".into(), R::Number(1.))]);
        assert_eq!(
            getter
                .invoke(&[R::object([("a".into(), nested.clone())])], &mut budget)
                .unwrap(),
            nested
        );
        assert_eq!(
            getter
                .invoke(&[R::object([("a".into(), first.clone())])], &mut budget)
                .unwrap(),
            R::Undefined
        );
        assert_eq!(getter.invoke(&[first], &mut budget).unwrap(), R::Undefined);
        plain.set_field("getter", R::Null, &mut budget).unwrap();
        assert!(R::selection_getter(&plain, &mut Budget::new(0, 100)).is_err());
        assert_eq!(plain.get("getter"), Some(R::Null));
    }
}
