//! Excel range/date and discrete groups. Calendar parts and numeric endpoint handling follow
//! LibreOffice abf91474804c dputil.cxx; manual membership follows dpgroup.cxx
//! and xepivot.cxx (MPL-2.0, LICENSE.LibreOffice).
use super::{
    formulas,
    model::Value,
    number_format,
    pivot::{Key, selected_key},
};
use std::collections::{BTreeMap, BTreeSet};

/// A group can replace its source field or add a derived cache field.
/// IDs 16384..32768 identify derived fields independently of worksheet columns;
/// XLSX maps them to its cache indexes. Derived fields have a name.
#[derive(Clone)]
pub struct PivotFieldGroup {
    pub field: usize,
    pub base: usize,
    pub name: Option<String>,
    pub parent: Option<usize>,
    pub group_by: String,
    pub start: f64,
    pub end: f64,
    pub interval: f64,
    pub auto_start: bool,
    pub auto_end: bool,
    /// Original Excel groupItems, including lower/upper out-of-range captions.
    /// Empty uses generated captions. Localized captions survive range refreshes.
    pub labels: Vec<String>,
    /// Typed group values and their source members, in display order.
    /// Only used when group_by is "discrete". Unlisted values remain ungrouped.
    pub items: Vec<(Value<String>, Vec<Value<String>>)>,
}

pub(super) struct ResolvedGroup {
    pub group: PivotFieldGroup,
    pub items: Vec<Value<String>>,
    members: BTreeMap<Key, usize>,
    keys: BTreeMap<Key, usize>,
    date1904: bool,
}

fn year(value: f64, date1904: bool) -> i64 {
    formulas::date_difference::calendar(value.floor() as i64, date1904).0
}

// Decimal interval endpoints can land a few binary ULPs below an integer.
fn quotient(value: f64) -> f64 {
    let rounded = value.round();
    if (value - rounded).abs() <= 4. * f64::EPSILON * value.abs().max(1.) {
        rounded
    } else {
        value
    }
}

impl PivotFieldGroup {
    /// Combine displayed manual groups into a new derived field. Membership is
    /// flattened to physical source values, as in LibreOffice GroupDataPilot.
    /// The caller links this source field's parent to the returned field.
    pub fn regroup(
        &self,
        selected: &[Value<String>],
        label: Value<String>,
        field: usize,
        name: String,
        limit: usize,
    ) -> Result<Self, String> {
        if self.group_by != "discrete"
            || self.base >= 16_384
            || !(16_384..32_768).contains(&self.field)
            || !(16_384..32_768).contains(&field)
            || field == self.field
            || self.parent == Some(field)
            || selected.is_empty()
        {
            return Err("Invalid source or target for manual grouping".into());
        }
        let mut work = limit;
        self.validate(false, &mut work)?;
        let mut labels = BTreeMap::new();
        for (index, (label, _)) in self.items.iter().enumerate() {
            let key = selected_key(label, &mut work).ok_or("Pivot grouping exceeds limit")?;
            labels.insert(key, index);
        }
        let mut selected_keys = BTreeSet::new();
        let mut member_keys = BTreeSet::new();
        let mut members = Vec::new();
        for value in selected {
            let key = selected_key(value, &mut work)
                .ok_or("Invalid pivot selection or limit exceeded")?;
            if !selected_keys.insert(key.clone()) {
                continue;
            }
            let values = labels
                .get(&key)
                .map_or(std::slice::from_ref(value), |&index| {
                    self.items[index].1.as_slice()
                });
            for value in values {
                let key = selected_key(value, &mut work).ok_or("Pivot grouping exceeds limit")?;
                if member_keys.insert(key) {
                    members.push(value.clone());
                }
            }
        }
        let mut group = self.clone();
        group.field = field;
        group.name = Some(name);
        group.items.clear();
        for (label, values) in &self.items {
            let key = selected_key(label, &mut work).ok_or("Pivot grouping exceeds limit")?;
            if !selected_keys.contains(&key) {
                group.items.push((label.clone(), values.clone()));
            }
        }
        group.items.push((label, members));
        group.validate(false, &mut work)?;
        Ok(group)
    }

    pub(super) fn eligible(&self, n: f64, date1904: bool) -> bool {
        n.is_finite()
            && (self.group_by == "range"
                || if date1904 {
                    (-1460. ..2_957_004.).contains(&n)
                } else {
                    (1. ..2_958_466.).contains(&n)
                })
    }

    pub(super) fn count(&self, date1904: bool) -> Option<usize> {
        let count = match self.group_by.as_str() {
            "years" => (year(self.end, date1904) - year(self.start, date1904) + 1) as f64,
            "quarters" => 4.,
            "months" => 12.,
            "days" if self.interval == 1. => 366.,
            "days" => ((self.end.floor() - self.start.floor()) / self.interval).floor() + 1.,
            "hours" => 24.,
            "minutes" | "seconds" => 60.,
            "range" => quotient((self.end - self.start) / self.interval)
                .ceil()
                .max(1.),
            _ => return None,
        };
        (count.is_finite() && (1. ..=1_048_576.).contains(&count)).then_some(count as usize)
    }

    pub(super) fn validate(&self, date1904: bool, work: &mut usize) -> Result<(), String> {
        *work = work
            .checked_sub(256 + self.group_by.len())
            .ok_or("Pivot grouping exceeds limit")?;
        if self.group_by == "discrete" {
            if self.name.is_none()
                || self.items.is_empty()
                || self.items.len() > 1_048_576
                || !self.labels.is_empty()
                || self.start != 0.
                || self.end != 0.
                || self.interval != 1.
                || self.auto_start
                || self.auto_end
            {
                return Err("Invalid discrete pivot grouping".into());
            }
            let mut labels = BTreeMap::new();
            let mut members = BTreeMap::new();
            for (index, (label, values)) in self.items.iter().enumerate() {
                let key = selected_key(label, work)
                    .ok_or("Invalid pivot group label or limit exceeded")?;
                if labels.insert(key, index).is_some() {
                    return Err("Duplicate pivot group label".into());
                }
                for value in values {
                    let key = selected_key(value, work)
                        .ok_or("Invalid pivot group member or limit exceeded")?;
                    if members
                        .insert(key, index)
                        .is_some_and(|prior| prior != index)
                    {
                        return Err("Pivot item belongs to multiple groups".into());
                    }
                }
            }
        } else if !self.items.is_empty() {
            return Err("Unexpected discrete pivot members".into());
        }
        let date = self.group_by != "range" && self.group_by != "discrete";
        let min = if date1904 { -1460. } else { 1. };
        let max = if date1904 { 2_957_004. } else { 2_958_466. };
        if !self.start.is_finite()
            || !self.end.is_finite()
            || self.start > self.end
            || !self.interval.is_finite()
            || self.interval <= 0.
            || date
                && (!(min..max).contains(&self.start)
                    || !(min..max).contains(&self.end)
                    || self.interval.fract() != 0.
                    || self.interval < 1.)
            || date && self.group_by != "days" && self.interval != 1.
        {
            return Err("Invalid pivot grouping interval".into());
        }
        let count = if self.group_by == "discrete" {
            0
        } else {
            self.count(date1904).ok_or("Pivot grouping exceeds limit")?
        };
        if !self.labels.is_empty() && self.labels.len() != count + 2 {
            return Err("Invalid pivot grouping labels".into());
        }
        for label in self.labels.iter().chain(self.name.iter()).chain(
            self.items
                .iter()
                .flat_map(|(label, members)| std::iter::once(label).chain(members))
                .filter_map(|v| match v {
                    Value::Text(s) | Value::Error(s) => Some(s),
                    _ => None,
                }),
        ) {
            *work = work
                .checked_sub(label.len().saturating_add(64))
                .ok_or("Pivot grouping exceeds limit")?;
            if label.encode_utf16().count() > 32767
                || label.chars().any(|c| {
                    c < ' ' && !matches!(c, '\t' | '\n' | '\r')
                        || matches!(c, '\u{fffe}' | '\u{ffff}')
                })
            {
                return Err("Invalid pivot grouping label".into());
            }
        }
        if self.name.as_ref().is_some_and(String::is_empty) {
            return Err("Empty pivot group name".into());
        }
        Ok(())
    }

    pub(super) fn resolve(
        &self,
        bounds: Option<(f64, f64, bool)>,
        date1904: bool,
        work: &mut usize,
    ) -> Option<ResolvedGroup> {
        if self.group_by == "discrete" {
            let mut keys = BTreeMap::new();
            let mut members = BTreeMap::new();
            let mut items = Vec::new();
            for (index, (label, values)) in self.items.iter().enumerate() {
                keys.insert(selected_key(label, work)?, index);
                items.push(label.clone());
                for value in values {
                    members.insert(selected_key(value, work)?, index);
                }
            }
            let mut group = self.clone();
            group.items.clear();
            return Some(ResolvedGroup {
                group,
                items,
                members,
                keys,
                date1904,
            });
        }
        *work = work.checked_sub(
            self.labels.iter().map(|s| s.len() + 32).sum::<usize>()
                + self.name.as_ref().map_or(0, String::len)
                + 256,
        )?;
        let mut group = self.clone();
        group.labels = Vec::new();
        let integer_only = bounds.is_none_or(|(_, _, integer)| integer)
            && self.start.fract() == 0.
            && self.end.fract() == 0.
            && self.interval.fract() == 0.;
        if let Some((start, end, _)) = bounds {
            if group.auto_start {
                group.start = start;
            }
            if group.auto_end {
                group.end = end;
            }
        }
        // A manually fixed end can fall below a new automatic start (or vice versa).
        if group.start > group.end {
            if group.auto_start {
                group.start = group.end;
            } else {
                group.end = group.start;
            }
        }
        let count = group.count(date1904)?;
        *work = work.checked_sub((count + 2).checked_mul(256)?)?;
        let mut labels = Vec::with_capacity(count + 2);
        let mut keys = BTreeMap::new();
        for index in 0..count + 2 {
            let original = if index == 0 {
                (group.start == self.start).then_some(0)
            } else if index == count + 1 {
                (group.end == self.end).then(|| self.labels.len().saturating_sub(1))
            } else if group.group_by == "years" {
                let offset = year(group.start, date1904) - year(self.start, date1904);
                usize::try_from(index as i64 + offset)
                    .ok()
                    .filter(|&i| i > 0 && i + 1 < self.labels.len())
            } else if matches!(group.group_by.as_str(), "range" | "days")
                && (group.group_by == "range" || group.interval != 1.)
            {
                (group.start == self.start)
                    .then_some(index)
                    .filter(|&i| i + 1 < self.labels.len())
            } else {
                Some(index)
            };
            let label = match original.and_then(|i| self.labels.get(i)) {
                Some(label) => {
                    *work = work.checked_sub(label.len())?;
                    label.clone()
                }
                None => group.label(index, date1904, integer_only, work)?,
            };
            let key = selected_key(&Value::Text(label.clone()), work)?;
            keys.entry(key).or_insert(index);
            labels.push(label);
        }
        Some(ResolvedGroup {
            group,
            items: labels.into_iter().map(Value::Text).collect(),
            members: BTreeMap::new(),
            keys,
            date1904,
        })
    }

    fn label(
        &self,
        index: usize,
        date1904: bool,
        integer_only: bool,
        work: &mut usize,
    ) -> Option<String> {
        let count = self.count(date1904)?;
        let date = |n, format, work: &mut usize| {
            number_format::text(n, format, date1904, number_format::Mode::ExcelDisplay, work)
        };
        if index == 0 || index == count + 1 {
            let value = if index == 0 {
                self.start
            } else if self.group_by == "range" && self.auto_end {
                self.start + count as f64 * self.interval
            } else {
                self.end
            };
            let label = if self.group_by == "range" {
                number_format::number(value, false)
            } else {
                date(value, "yyyy-mm-dd", work)?
            };
            return Some(format!("{}{label}", if index == 0 { '<' } else { '>' }));
        }
        *work = work.checked_sub(128)?;
        Some(match self.group_by.as_str() {
            "years" => (year(self.start, date1904) + index as i64 - 1).to_string(),
            "quarters" => format!("Q{index}"),
            "months" => [
                "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
            ][index - 1]
                .into(),
            "days" if self.interval == 1. => {
                let base = formulas::date_text::parse("2000-01-01", date1904)?.0 as f64;
                date(base + index as f64 - 1., "d-mmm", work)?
            }
            "days" => {
                let start = self.start.floor() + (index - 1) as f64 * self.interval;
                let end = (start + self.interval - 1.).min(self.end.floor());
                format!(
                    "{} - {}",
                    date(start, "yyyy-mm-dd", work)?,
                    date(end, "yyyy-mm-dd", work)?
                )
            }
            "hours" | "minutes" | "seconds" => format!("{:02}", index - 1),
            "range" => {
                let start = self.start + (index - 1) as f64 * self.interval;
                let mut end = start + self.interval;
                if integer_only && end != self.end {
                    end -= 1.;
                }
                let end = if self.auto_end {
                    end
                } else {
                    end.min(self.end)
                };
                format!(
                    "{}-{}",
                    number_format::number(start, false),
                    number_format::number(end, false)
                )
            }
            _ => return None,
        })
    }
}

impl ResolvedGroup {
    // LibreOffice dpgroup.cxx IsInGroup/HasCommonElement: an automatic
    // member represents itself; named manual groups intersect by source items.
    pub(super) fn contains_source_key(&self, group: &Key, source: &Key) -> bool {
        match self.members.get(source).or_else(|| self.keys.get(source)) {
            Some(&index) => *group == Key::Group(index),
            None => group == source,
        }
    }

    pub(super) fn shares_members(
        &self,
        key: &Key,
        other: &Self,
        other_key: &Key,
        work: &mut usize,
    ) -> Option<bool> {
        let Key::Group(index) = key else {
            return Some(other.contains_source_key(other_key, key));
        };
        for (member, owner) in &self.members {
            *work = work.checked_sub(64)?;
            if owner == index && other.contains_source_key(other_key, member) {
                return Some(true);
            }
        }
        Some(false)
    }
    pub(super) fn selected_key(&self, value: &Value<String>, work: &mut usize) -> Option<Key> {
        let key = selected_key(value, work)?;
        Some(
            self.keys
                .get(&key)
                .map_or(key.clone(), |&index| Key::Group(index)),
        )
    }
    pub(super) fn value(
        &self,
        value: &Value<String>,
        work: &mut usize,
    ) -> Option<(Key, Value<String>)> {
        if self.group.group_by == "discrete" {
            if let Some(&index) = self.members.get(&selected_key(value, work)?) {
                return Some((Key::Group(index), self.items.get(index)?.clone()));
            }
            return Some((self.selected_key(value, work)?, value.clone()));
        }
        let Value::Number(n) = value else {
            return Some((self.selected_key(value, work)?, value.clone()));
        };
        let count = self.items.len() - 2;
        let group = &self.group;
        let index = if *n < group.start {
            0
        } else if *n > group.end {
            count + 1
        } else {
            match group.group_by.as_str() {
                "range" => {
                    (quotient((n - group.start) / group.interval).floor() as usize).min(count - 1)
                        + 1
                }
                "years" => {
                    (year(*n, self.date1904) - year(group.start, self.date1904)) as usize + 1
                }
                "quarters" | "months" => {
                    let month = formulas::date_difference::calendar(n.floor() as i64, self.date1904)
                        .1 as usize;
                    if group.group_by == "months" {
                        month
                    } else {
                        (month - 1) / 3 + 1
                    }
                }
                "days" if group.interval == 1. => {
                    let (_, month, day) =
                        formulas::date_difference::calendar(n.floor() as i64, self.date1904);
                    [0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335][month as usize - 1]
                        + day as usize
                }
                "days" => ((n.floor() - group.start.floor()) / group.interval).floor() as usize + 1,
                "hours" | "minutes" | "seconds" => {
                    let seconds = ((n - n.floor()) * 86400.).round() as usize % 86400;
                    match group.group_by.as_str() {
                        "hours" => seconds / 3600 + 1,
                        "minutes" => seconds / 60 % 60 + 1,
                        _ => seconds % 60 + 1,
                    }
                }
                _ => return None,
            }
        };
        let Value::Text(label) = self.items.get(index)? else {
            return None;
        };
        *work = work.checked_sub(64 + label.len())?;
        Some((Key::Group(index), Value::Text(label.clone())))
    }
}

// Keep fractional thresholds precise; display number formats deliberately round.
pub(super) fn iso_date(value: f64, date1904: bool) -> String {
    let seconds = (value - value.floor()) * 86400.;
    let day = value.floor() as i64 + (seconds / 86400.).floor() as i64;
    let seconds = seconds % 86400.;
    let (year, month, date) = formulas::date_difference::calendar(day, date1904);
    let hour = (seconds / 3600.).floor() as u32;
    let minute = (seconds / 60.).floor() as u32 % 60;
    let second = seconds % 60.;
    format!("{year:04}-{month:02}-{date:02}T{hour:02}:{minute:02}:{second:015.12}")
}
