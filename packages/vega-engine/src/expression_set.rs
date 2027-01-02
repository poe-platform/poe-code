use super::{Result, RuntimeValue as R};
use crate::Budget;
use std::{cell::RefCell, rc::Rc};

#[derive(Default)]
pub struct RuntimeSet {
    pub(crate) values: Vec<R>,
    // Captured keys survive Date edits and clear(), as in d3 InternSet.
    pub(crate) intern: Option<Vec<(R, R)>>,
    pub(crate) fields: Vec<(Vec<u16>, R)>,
}
impl RuntimeSet {
    pub(crate) fn children(&self) -> impl Iterator<Item = &R> {
        self.values
            .iter()
            .chain(
                self.intern
                    .iter()
                    .flatten()
                    .flat_map(|(key, value)| [key, value]),
            )
            .chain(self.fields.iter().map(|(_, value)| value))
    }
    pub(crate) fn edge_count(&self) -> usize {
        self.values
            .len()
            .saturating_add(
                self.intern
                    .as_ref()
                    .map_or(0, |v| v.len().saturating_mul(2)),
            )
            .saturating_add(self.fields.len())
    }
}
pub(crate) fn same(a: &R, b: &R) -> bool {
    a == b || matches!((a,b),(R::Number(a),R::Number(b)) if a.is_nan() && b.is_nan())
}
impl R {
    pub(crate) fn intern_set(values: Vec<R>, budget: &mut Budget) -> Result<R> {
        budget.items(values.len())?;
        budget.charge(values.len())?;
        let mut intern: Vec<(R, R)> = Vec::new();
        let mut members: Vec<R> = Vec::new();
        for value in values {
            let key = match &value {
                R::Date(value) => R::Number(value.get()),
                R::Number(value) if *value == 0. => R::Number(0.),
                _ => value.clone(),
            };
            let width = match &key {
                R::String(v) => v.len().saturating_add(1),
                _ => 1,
            };
            budget.charge(intern.len().saturating_add(1).saturating_mul(width))?;
            if intern.iter().any(|(old, _)| same(old, &key)) {
                continue;
            }
            budget.items(intern.len().saturating_add(1).saturating_mul(3))?;
            intern.push((key, value.clone()));
            members.push(if matches!(value,R::Number(n) if n==0.) {
                R::Number(0.)
            } else {
                value
            });
        }
        Ok(R::Set(Rc::new(RefCell::new(RuntimeSet {
            values: members,
            intern: Some(intern),
            fields: Vec::new(),
        }))))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn intern_set_captures_date_keys_and_retains_distinct_objects() {
        let mut budget = Budget::new(10000, 1000);
        let a = R::Date(Rc::new(std::cell::Cell::new(100.)));
        let b = R::Date(Rc::new(std::cell::Cell::new(100.)));
        let object = R::object([]);
        let other = R::object([]);
        let result = R::intern_set(
            vec![
                a.clone(),
                b,
                R::Number(100.),
                object.clone(),
                other.clone(),
                R::Number(f64::NAN),
                R::Number(f64::NAN),
                R::Number(-0.),
                R::Number(0.),
            ],
            &mut budget,
        )
        .unwrap();
        assert_eq!(result.get("size"), Some(R::Number(5.)));
        let R::Set(set) = &result else { panic!() };
        let set = set.borrow();
        assert_eq!(set.values[0], a);
        assert_eq!(set.values[1], object);
        assert_eq!(set.values[2], other);
        assert_eq!(set.values[4].number().to_bits(), 0f64.to_bits());
        if let R::Date(value) = a {
            value.set(300.);
        }
        assert_eq!(set.intern.as_ref().unwrap()[0].0, R::Number(100.));
        assert_eq!(set.intern.as_ref().unwrap()[0].1.number(), 300.);
        assert!(R::intern_set(vec![R::Number(1.); 10], &mut Budget::new(2, 100)).is_err());
    }
}
