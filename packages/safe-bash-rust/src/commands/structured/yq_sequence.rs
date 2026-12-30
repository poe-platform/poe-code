//! Mike yq operators carry document provenance through each candidate sequence.
use super::{JVal, JqFault, JqScope, is_matching_outer_delim, jq_parser, split_jq_top, visit_jq};
use std::{
    borrow::Cow,
    cell::RefCell,
    collections::BTreeMap,
    ops::ControlFlow,
    rc::{Rc, Weak},
};

mod aliases;
mod contains;
mod comparison;
mod explode;
mod format_datetime;
mod keys;
mod map_values;
mod merge;
mod pick;
mod omit;
mod parent;
mod properties;
mod sort_keys;
mod sort_by;
pub(super) mod timestamp;
mod timestamp_arithmetic;

pub(super) const PRETTY_PRINT: &str = r#"(... | (select(tag != "!!str"), select(tag == "!!str") | select(test("^([yY]|[yY][eE][sS]|[nN]|[nN][oO]|[oO][nN]|[oO][fF][fF])$") | not))) style = """#;

pub(super) fn index_key<'a>(base: &JVal, key: &'a JVal) -> Result<Cow<'a, JVal>, JqFault> {
    if matches!(base, JVal::Object(_))
        && matches!(key, JVal::Null | JVal::Bool(_) | JVal::Number(_, _))
    {
        return Ok(Cow::Owned(JVal::Str(key.to_raw_string(true, false))));
    }
    let (JVal::Array(items), JVal::Str(text)) = (base, key) else {
        return Ok(Cow::Borrowed(key));
    };
    let index = text.parse::<i64>().map_err(|error| {
        let reason = if matches!(
            error.kind(),
            std::num::IntErrorKind::PosOverflow | std::num::IntErrorKind::NegOverflow
        ) {
            "value out of range"
        } else {
            "invalid syntax"
        };
        format!(
            "cannot index array with '{text}' (strconv.ParseInt: parsing {}: {reason})",
            key.to_json_string(true, false, 0)
        )
    })?;
    if index < -(items.len() as i64) {
        return Err(JqFault::Error(
            1,
            JVal::Str(format!(
                "index [{index}] out of range, array size is {}",
                items.len()
            )),
        ));
    }
    Ok(Cow::Owned(JVal::Number(index as f64, None)))
}

#[derive(Clone)]
pub(super) struct Candidate {
    pub(super) value: Rc<JVal>,
    // Selections share source nodes; computed values are detached.
    source: Option<Rc<RefCell<Source>>>,
    path: Vec<JVal>,
    // Parsed keys have a string path; generated index keys have no path.
    key_node: Option<bool>,
    key_parsed: bool,
    key_quote: Option<super::yq_style::Quote>,
    key: Option<super::yq_style::Key>,
    parsed_children: bool,
    missing: bool,
    pub(super) document: Option<usize>,
    pub(super) root: bool,
    pub(super) origin: usize,
    scalar_text: Option<Rc<str>>,
    pub(super) style: Option<Rc<super::yq_style::Style>>,
}

// Weak children avoid retaining discarded selections. Replacing a node detaches
// its old children; updating a child still changes its current ancestors.
pub(super) struct Source {
    candidate: Candidate,
    parent: Option<(Rc<RefCell<Source>>, JVal)>,
    // The final flag distinguishes a mapping key from its value at the same entry.
    children: BTreeMap<(String, Option<usize>, bool), Weak<RefCell<Source>>>,
}

impl Candidate {
    fn current(&self) -> Self {
        let Some(source) = &self.source else {
            let mut candidate = self.clone();
            candidate.source = Some(Rc::new(RefCell::new(Source {
                candidate: self.clone(),
                parent: None,
                children: BTreeMap::new(),
            })));
            return candidate;
        };
        let current = source.borrow();
        Self {
            value: current.candidate.value.clone(),
            style: current.candidate.style.clone(),
            scalar_text: current.candidate.scalar_text.clone(),
            missing: current.candidate.missing,
            ..self.clone()
        }
    }

    fn commit(&self, vars: &JqScope<'_>) -> Result<(), JqFault> {
        let Some(source) = &self.source else {
            return Ok(());
        };
        let mut updated = self.clone();
        updated.source = None;
        let mut node = source.clone();
        for child in std::mem::take(&mut node.borrow_mut().children).into_values() {
            if let Some(child) = child.upgrade() {
                child.borrow_mut().parent = None;
            }
        }
        loop {
            let mut remaining = vars.max_value_bytes;
            charge(&updated.value, &mut remaining)?;
            if updated
                .style
                .as_ref()
                .is_some_and(|style| style.bytes > remaining)
            {
                return Err(JqFault::Limit("maxMemoryBytes"));
            }
            let parent = {
                let mut source = node.borrow_mut();
                source.candidate = updated.clone();
                source.parent.clone()
            };
            let Some((parent, key)) = parent else {
                return aliases::refresh_sources(&node, vars);
            };
            updated = if updated.key_node == Some(true) {
                parent.borrow().candidate.assign_key(&key, &updated)?
            } else {
                parent.borrow().candidate.assign(&[key], &updated, false)?
            };
            node = parent;
        }
    }

    // Numeric alias operands use their names, never the referenced values.
    fn multiply_alias(&self, right: &Self, limit: usize) -> Result<Option<Self>, JqFault> {
        let left_alias = self.style.as_ref().and_then(|style| style.alias.as_ref());
        let right_alias = right.style.as_ref().and_then(|style| style.alias.as_ref());
        let (alias, partner, name, on_left) = match (left_alias, right_alias) {
            (Some(alias), None) => (self, right, &alias.name, true),
            (None, Some(alias)) => (right, self, &alias.name, false),
            _ => return Ok(None),
        };
        let partner_value = partner.arithmetic_value()?;
        if !matches!(partner_value.as_ref(), JVal::Number(_, _) | JVal::Str(_)) {
            return Ok(None);
        }
        let tag = custom_numeric_tag(name);
        let numeric = matches!(tag, Some("!!int" | "!!float"));
        let value = if numeric {
            if tag == Some("!!int") && super::yq_tag(&partner_value) != "!!float" {
                let mut value = integer(name)?;
                let unsigned = name.strip_prefix(['+', '-']).unwrap_or(name);
                if (unsigned.starts_with("0x") || unsigned.starts_with("0X"))
                    && let JVal::Number(_, Some(text)) = &mut value
                {
                    *text = std::sync::Arc::new(super::NumberText::YqHex {
                        decimal: text.text().into(),
                        source: name.as_str().into(),
                    });
                }
                value
            } else {
                let number = name.replace('_', "").parse::<f64>().map_err(|_| {
                    format!(
                        "strconv.ParseFloat: parsing {}: invalid syntax",
                        JVal::Str(name.clone()).to_json_string(true, false, 0)
                    )
                })?;
                JVal::Number(
                    number,
                    Some(std::sync::Arc::new(super::NumberText::YqFloat(
                        name.replace('_', "").into(),
                    ))),
                )
            }
        } else if super::yq_tag(&partner_value) == "!!float" {
            return Err(format!(
                "cannot multiply {} with {}",
                if on_left { "" } else { "!!float" },
                if on_left { "!!float" } else { "" }
            )
            .into());
        } else if on_left {
            integer(name)?
        } else {
            JVal::Str(name.clone())
        };
        let (left, right) = if on_left {
            (&value, partner_value.as_ref())
        } else {
            (partner_value.as_ref(), &value)
        };
        let mut value = arithmetic(left, right, "*", limit, ("", ""), (None, None))?;
        if numeric
            && on_left
            && let JVal::Number(number, Some(text)) = &mut value
            && number.is_finite()
            && let super::NumberText::YqFloat(source) = text.as_ref()
        {
            *text = std::sync::Arc::new(super::NumberText::Literal(source.clone()));
        }
        let style = if !numeric && !on_left {
            let JVal::Str(repeated) = &value else {
                unreachable!()
            };
            if repeated.is_empty() {
                return Err("yaml: alias value must not be empty".into());
            }
            let mut style = alias.style.as_deref().unwrap().clone();
            style.bytes = style
                .bytes
                .checked_sub(name.len())
                .and_then(|bytes| bytes.checked_add(repeated.len()))
                .filter(|bytes| *bytes <= limit)
                .ok_or(JqFault::Limit("maxMemoryBytes"))?;
            style.alias.as_mut().unwrap().name = repeated.clone();
            Some(Rc::new(style))
        } else {
            None
        };
        Ok(Some(Self {
            source: None,
            value: Rc::new(value),
            style,
            scalar_text: None,
            ..self.clone()
        }))
    }

    fn arithmetic_value(&self) -> Result<std::borrow::Cow<'_, JVal>, JqFault> {
        if let Some(("!!int", text)) = self.style.as_ref().and_then(|style| style.typed.as_ref()) {
            let mut value = integer(text)?;
            let unsigned = text.strip_prefix(['+', '-']).unwrap_or(text);
            if (unsigned.starts_with("0x") || unsigned.starts_with("0X"))
                && let JVal::Number(_, Some(spelling)) = &mut value
            {
                *spelling = std::sync::Arc::new(super::NumberText::YqHex {
                    decimal: spelling.text().into(),
                    source: text.as_str().into(),
                });
            }
            Ok(std::borrow::Cow::Owned(value))
        } else if let Some(float) = self.style.as_ref().and_then(|style| style.float.as_ref()) {
            Ok(std::borrow::Cow::Owned(JVal::Number(
                parse_scalar_float(&float.text)?,
                Some(std::sync::Arc::new(super::NumberText::YqFloat(
                    float.text.as_str().into(),
                ))),
            )))
        } else {
            Ok(std::borrow::Cow::Borrowed(&self.value))
        }
    }

    fn scalar_spelling(&self) -> Option<&str> {
        self.scalar_text.as_deref().or_else(|| {
            self.style.as_ref().and_then(|style| {
                style
                    .scalar_text
                    .as_deref()
                    .or_else(|| style.typed.as_ref().map(|(_, text)| text.as_str()))
                    .or_else(|| style.float.as_ref().map(|scalar| scalar.text.as_str()))
                    .or_else(|| style.null.as_ref().map(|scalar| scalar.text.as_str()))
            })
        })
    }

    fn set_tag(&mut self, tag: &str) {
        let text = self
            .scalar_spelling()
            .map(str::to_owned)
            .unwrap_or_else(|| self.value.to_raw_string(true, false));
        let style = self.style.get_or_insert_with(|| {
            Rc::new(super::yq_style::Style {
                bytes: size_of::<super::yq_style::Style>(),
                ..Default::default()
            })
        });
        let style = Rc::make_mut(style);
        let explicit = style.tagged.get();
        style.bytes = style
            .bytes
            .saturating_sub(style.custom_tag.as_ref().map_or(0, String::len))
            .saturating_sub(style.typed.as_ref().map_or(0, |(_, text)| text.len()))
            .saturating_sub(style.float.as_ref().map_or(0, |scalar| scalar.text.len()))
            .saturating_sub(style.null.as_ref().map_or(0, |scalar| scalar.text.len()));
        style.custom_tag = None;
        style.typed = None;
        style.float = None;
        if let Some(null) = &style.null {
            null.tagged.set(false);
        }
        style.string_tagged.set(false);
        style.tagged.set(false);
        let standard = match tag {
            "!!str" | "tag:yaml.org,2002:str" => Some("!!str"),
            "!!int" | "tag:yaml.org,2002:int" => Some("!!int"),
            "!!float" | "tag:yaml.org,2002:float" => Some("!!float"),
            "!!bool" | "tag:yaml.org,2002:bool" => Some("!!bool"),
            "!!timestamp" | "tag:yaml.org,2002:timestamp" => Some("!!timestamp"),
            "!!null" | "tag:yaml.org,2002:null" => Some("!!null"),
            "!!seq" | "tag:yaml.org,2002:seq" => Some("!!seq"),
            "!!map" | "tag:yaml.org,2002:map" => Some("!!map"),
            _ => None,
        };
        if let Some(tag) = standard {
            if !matches!(&*self.value, JVal::Array(_) | JVal::Object(_))
                && !matches!(tag, "!!seq" | "!!map")
            {
                if tag == "!!str" {
                    self.value = Rc::new(JVal::Str(text.clone()));
                    style.string_tagged.set(explicit);
                }
                style.tagged.set(explicit);
                style.typed = Some((tag, text));
            } else if explicit || tag != super::yq_tag(&self.value) {
                style.custom_tag = Some(tag.to_owned());
            } else {
                style.typed = Some((tag, String::new()));
            }
        } else {
            style.custom_tag = Some(tag.to_owned());
            // Retain the original scalar spelling when changing only its tag.
            if !matches!(&*self.value, JVal::Array(_) | JVal::Object(_)) {
                style.typed = Some((super::yq_tag(&self.value), text));
            }
        }
        style.bytes = style
            .bytes
            .saturating_add(style.custom_tag.as_ref().map_or(0, String::len))
            .saturating_add(style.typed.as_ref().map_or(0, |(_, text)| text.len()))
            .saturating_add(style.null.as_ref().map_or(0, |scalar| scalar.text.len()));
    }

    fn guessed_tag<'a>(&self, text: &str, tag: &'a str) -> Cow<'a, str> {
        let alias = self.style.as_ref().is_some_and(|style| style.alias.is_some());
        if tag.starts_with("!!") {
            Cow::Borrowed(tag)
        } else if !text.is_empty()
            && (alias || !matches!(&*self.value, JVal::Array(_) | JVal::Object(_)))
        {
            use config_mutations_rust::value::Value;
            use config_mutations_rust::yaml::document::{self, Kind};
            let source: Vec<_> = text.encode_utf16().collect();
            let Ok(syntax) = document::scan_yq_first(&source) else {
                return Cow::Borrowed(tag);
            };
            let root = &syntax.nodes[syntax.root];
            if let Some(tag) = &root.tag {
                return Cow::Owned(String::from_utf16_lossy(tag).replace("tag:yaml.org,2002:", "!!"));
            }
            if root.kind == Kind::Scalar && !root.quoted && root.block.is_none() {
                let text = String::from_utf16_lossy(&root.text);
                if timestamp::is_timestamp(&text) {
                    return Cow::Borrowed("!!timestamp");
                }
                if let Some(tag) = custom_numeric_tag(&text) {
                    return Cow::Borrowed(tag);
                }
                if text.is_empty() {
                    return Cow::Borrowed("!!null");
                }
            }
            Cow::Borrowed(match root.kind {
                Kind::Mapping => "!!map",
                Kind::Sequence => "!!seq",
                _ => match &root.scalar {
                    Some(Value::Null) => "!!null",
                    Some(Value::Bool(_)) => "!!bool",
                    Some(Value::Number(_)) => "!!float",
                    _ => "!!str",
                },
            })
        } else {
            Cow::Borrowed(tag)
        }
    }

    fn assignment_tag(&self) -> &str {
        if let Some(tag) = self
            .style
            .as_ref()
            .and_then(|style| style.custom_tag.as_deref())
        {
            if matches!(&*self.value, JVal::Array(_) | JVal::Object(_)) {
                return tag;
            }
            let text = self.scalar_spelling().or_else(|| match &*self.value {
                JVal::Str(text) => Some(text.as_str()),
                _ => None,
            });
            if let Some(text) = text {
                return if text.is_empty() {
                    tag
                } else {
                    super::yq_tag(&super::parse_nested_yaml(text))
                };
            }
        }
        self.style
            .as_ref()
            .and_then(|style| style.typed.as_ref())
            .map_or_else(|| super::yq_tag(&self.value), |(tag, _)| *tag)
    }

    fn truthy(&self) -> bool {
        self.style
            .as_ref()
            .is_some_and(|style| style.custom_tag.is_some() || style.alias.is_some())
            || self.value.is_truthy()
    }

    fn at_path(&self, path: &[JVal]) -> Result<Self, JqFault> {
        let mut selected = self.clone();
        for key in path {
            if selected
                .style
                .as_ref()
                .is_some_and(|style| style.alias.is_some())
            {
                selected = selected.alias_target()?;
            }
            selected = if let Some((start, end)) = super::extract_jq_slice_seg(key) {
                selected.sliced(
                    &JVal::Number(start as f64, None),
                    &JVal::Number(end as f64, None),
                )?
            } else {
                selected.indexed(key)?
            };
        }
        Ok(selected)
    }

    fn replace(
        &self,
        replacement: Self,
        keep_target_style: bool,
        clobber: bool,
        vars: &JqScope<'_>,
    ) -> Result<Self, JqFault> {
        if self.key_node == Some(true)
            && let Some(root) = self.source_root()
        {
            aliases::index_paths(&root, vars)?;
        }
        let mut target = self.current();
        if keep_target_style
            && target.assignment_tag() != replacement.assignment_tag()
            && let Some(style) = &mut target.style
        {
            // Native yq takes source presentation when the inferred
            // YAML type changes, including custom-tagged scalars.
            let style = Rc::make_mut(style);
            style.quote.set(None);
            style.block.set(None);
            style.flow.set(false);
            style.tagged.set(false);
            style.string_tagged.set(false);
            style.float = None;
            style.null = None;
            style.typed = None;
        }
        if clobber
            && let Some(style) = &mut target.style
        {
            // Replace the tag without mutating a shared source style.
            Rc::make_mut(style).custom_tag = replacement
                .style
                .as_ref()
                .and_then(|style| style.custom_tag.clone());
            let style = Rc::make_mut(style);
            if style.custom_tag.is_none() && style.tagged.get()
                && matches!(super::yq_tag(&replacement.value), "!!bool" | "!!int")
            {
                style.typed = Some((super::yq_tag(&replacement.value), replacement.value.to_raw_string(true, false)));
            }
        }
        if replacement.style.as_ref().is_none_or(|style| style.alias.is_none())
            && let Some(style) = &mut target.style
        {
            Rc::make_mut(style).alias = None;
        }
        let mut replacement = replacement;
        aliases::retain_source(&target, &mut replacement);
        let assigned =
            target.assign(&[], &replacement, keep_target_style)?;
        assigned.commit(vars)?;
        Ok(assigned)
    }

    fn assign(
        &self,
        path: &[JVal],
        replacement: &Self,
        keep_target_style: bool,
    ) -> Result<Self, JqFault> {
        if path.len() > 256 {
            return Err(JqFault::Limit("maxDepth"));
        }
        let Some((key, tail)) = path.split_first() else {
            let style = self
                .style
                .as_ref()
                .and_then(|style| style.updated(&self.value, &replacement.value));
            return Ok(Self {
                value: replacement.value.clone(),
                scalar_text: replacement.scalar_text.clone(),
                missing: replacement.missing,
                style: super::yq_style::Style::assigned(
                    style.as_deref(),
                    replacement.style.as_deref(),
                    &replacement.value,
                    keep_target_style
                        && replacement
                            .style
                            .as_ref()
                            .is_none_or(|style| style.alias.is_none()),
                ),
                ..self.clone()
            });
        };
        let selected = self.at_path(std::slice::from_ref(key))?;
        let assigned = selected.assign(tail, replacement, keep_target_style)?;
        let mut value = (*self.value).clone();
        let entry = if let JVal::Object(entries) = &mut value {
            let position = match key {
                JVal::Number(index, _) => Some(*index as usize),
                JVal::Str(name) => entries.iter().rposition(|(key, _)| key == name),
                _ => None,
            };
            if let Some(position) = position {
                entries[position].1 = (*assigned.value).clone();
            }
            position
        } else {
            None
        };
        if entry.is_none() {
            super::set_jq_jval_path(
                &mut value,
                std::slice::from_ref(key),
                (*assigned.value).clone(),
            )?;
        }
        let mut children = self
            .style
            .as_ref()
            .map_or_else(BTreeMap::new, |style| style.children.clone());
        if let Some((start, end)) = super::extract_jq_slice_seg(key) {
            let old_len = if let JVal::Array(items) = &*self.value {
                items.len()
            } else {
                0
            };
            let start = start.min(old_len);
            let end = end.clamp(start, old_len);
            let JVal::Array(items) = &*assigned.value else {
                unreachable!()
            };
            children = children
                .into_iter()
                .filter_map(|(key, style)| {
                    let index = key.parse::<usize>().ok()?;
                    if index < start {
                        Some((key, style))
                    } else if index >= end {
                        Some(((index - end + start + items.len()).to_string(), style))
                    } else {
                        None
                    }
                })
                .collect();
            if let Some(style) = &assigned.style {
                for (key, child) in &style.children {
                    if let Ok(index) = key.parse::<usize>() {
                        children.insert((start + index).to_string(), child.clone());
                    }
                }
            }
        } else {
            let key = match (&*self.value, entry, key) {
                (JVal::Object(entries), Some(index), _) => entries[index].0.clone(),
                (_, _, JVal::Str(key)) => key.clone(),
                (_, _, JVal::Number(n, _)) => {
                    let len = if let JVal::Array(items) = &*self.value {
                        items.len()
                    } else {
                        0
                    };
                    (if *n < 0.0 {
                        n.trunc() + len as f64
                    } else {
                        n.trunc()
                    })
                    .to_string()
                }
                _ => unreachable!(),
            };
            if let Some(style) = assigned.style.clone() {
                children.insert(key, style);
            } else {
                children.remove(&key);
            }
        }
        let style = self
            .style
            .as_ref()
            .and_then(|style| style.updated(&self.value, &value));
        let mut style = style
            .map(|style| (*style).clone())
            .unwrap_or_else(|| super::yq_style::Style {
                bytes: size_of::<super::yq_style::Style>(),
                ..Default::default()
            });
        // Native yq expands empty flow collections when inserting their first child.
        if match (&*self.value, &value) {
            (JVal::Object(before), JVal::Object(after)) => before.is_empty() && !after.is_empty(),
            (JVal::Array(before), JVal::Array(after)) => before.is_empty() && !after.is_empty(),
            _ => false,
        } {
            style.flow.set(false);
        }
        // Rebuilding an ancestor keeps its header even when a metadata edit
        // creates a missing child. assigned() handles inserted values.
        if let Some(previous) = &self.style {
            style.bytes = style
                .bytes
                .saturating_sub(style.document_header.len())
                .saturating_add(previous.document_header.len());
            style.document_header = previous.document_header.clone();
            style.empty_document = previous.empty_document && matches!(value, JVal::Null);
        }
        style.bytes = style.bytes.saturating_sub(
            style
                .children
                .values()
                .map(|child| child.bytes)
                .sum::<usize>(),
        );
        style.bytes = children.values().fold(style.bytes, |bytes, child| {
            bytes.saturating_add(child.bytes)
        });
        style.children = children;
        if let Some(key) = entry.and_then(|index| style.keys.get_mut(index))
            && key.value_style.is_some()
        {
            style.bytes = style.bytes.saturating_sub(key.value_style.as_ref().and_then(Option::as_ref).map_or(0, |s| s.bytes));
            style.bytes = style.bytes.saturating_add(assigned.style.as_ref().map_or(0, |s| s.bytes));
            key.value_style = Some(assigned.style);
        }
        Ok(Self {
            style: Some(Rc::new(style)),
            value: Rc::new(value),
            ..self.clone()
        })
    }

    fn native_path(&self) -> Vec<JVal> {
        if self.key_node == Some(false) {
            return Vec::new();
        }
        let mut path = self.path.clone();
        if self.key_node == Some(true)
            && let Some(key) = path.last_mut()
        {
            *key = JVal::Str(self.scalar_spelling().map_or_else(
                || self.value.to_raw_string(true, false),
                str::to_owned,
            ));
        }
        path
    }

    fn replacement_path(&self) -> Vec<JVal> {
        let mut path = self.native_path();
        // Derived values decode integer keys; other keys retain scalar spelling.
        if self.key_node == Some(true)
            && self.assignment_tag() == "!!int"
            && let Some(key) = path.last_mut()
        {
            *key = (*self.value).clone();
        }
        path
    }

    fn nice_path(&self) -> String {
        let mut text = String::new();
        for key in self.native_path() {
            match key {
                JVal::Number(n, _) => text.push_str(&format!("[{n}]")),
                JVal::Str(key) => {
                    if !text.is_empty() {
                        text.push('.');
                    }
                    text.push_str(&key);
                }
                _ => {}
            }
        }
        text
    }

    fn selected(&self, value: JVal, key: &str, entry: Option<usize>) -> Self {
        let mapping_key = entry.and_then(|index| self.style.as_ref()?.keys.get(index));
        let mut path = self
            .style
            .as_ref()
            .and_then(|style| style.alias.as_ref())
            .map_or_else(|| self.native_path(), |alias| alias.path.clone());
        path.push(if matches!(&*self.value, JVal::Array(_)) {
            JVal::Number(key.parse::<usize>().unwrap_or_default() as f64, None)
        } else {
            mapping_key
                .and_then(|key| {
                    let style = key.style.as_deref();
                    let tag = style
                        .and_then(|style| {
                            style.custom_tag.as_deref()
                                .or_else(|| style.typed.as_ref().map(|(tag, _)| *tag))
                        })
                        .unwrap_or_else(|| super::yq_tag(&key.value));
                    if tag != "!!int" || style.is_some_and(|style| style.float.is_some()) {
                        return None;
                    }
                    let text = style
                        .and_then(|style| style.typed.as_ref().map(|(_, text)| text.as_str()))
                        .or_else(|| style.and_then(|style| style.scalar_text.as_deref()));
                    // YQ leaves keys that its integer decoder rejects as strings.
                    integer(text.unwrap_or(&key.value.to_raw_string(true, false))).ok()
                })
                .unwrap_or_else(|| JVal::Str(key.to_owned()))
        });
        let missing = matches!(&value, JVal::Null)
            && match &*self.value {
                JVal::Object(items) => !items.iter().any(|(name, _)| name == key),
                JVal::Null => true,
                _ => false,
            };
        let mut selected = Self {
            source: None,
            value: Rc::new(value),
            missing,
            path,
            key_node: None,
            key_parsed: self.parsed_children || matches!(&*self.value, JVal::Object(_)),
            key: mapping_key.cloned(),
            key_quote: if matches!(&*self.value, JVal::Object(_)) {
                self.style
                    .as_ref()
                    .and_then(|style| style.children.get(key))
                    .and_then(|style| style.key_quote.get())
            } else {
                None
            },
            style: self
                .style
                .as_ref()
                .and_then(|style| style.children.get(key).cloned()),
            scalar_text: None,
            root: false,
            ..self.clone()
        };
        if let Some(index) = entry {
            selected.style = self.style.as_ref().and_then(|style| style.entry_style(key, index)).cloned();
            selected.key_quote = selected.style.as_ref().and_then(|style| style.key_quote.get());
        }
        if let Some(source) = &self.source {
            let mut source_node = source.borrow_mut();
            let identity = (key.to_owned(), entry, false);
            let child = source_node.children.get(&identity).and_then(Weak::upgrade);
            selected.source = Some(child.unwrap_or_else(|| {
                let child = Rc::new(RefCell::new(Source {
                    candidate: selected.clone(),
                    parent: Some((source.clone(), entry.map_or_else(
                        || selected.path.last().unwrap().clone(),
                        |index| JVal::Number(index as f64, None),
                    ))),
                    children: BTreeMap::new(),
                }));
                source_node
                    .children
                    .insert(identity, Rc::downgrade(&child));
                child
            }));
        }
        selected
    }

    fn entry(&self, index: usize) -> Self {
        let JVal::Object(entries) = &*self.value else {
            unreachable!()
        };
        let (name, value) = &entries[index];
        self.selected(value.clone(), name, Some(index))
    }

    fn lookup(&self, index: &JVal, vars: &JqScope<'_>) -> Result<Self, JqFault> {
        let mut candidate = self.current();
        if matches!(&*candidate.value, JVal::Null) {
            let child = Self {
                style: None,
                scalar_text: None,
                ..candidate.clone()
            };
            candidate = candidate.assign(std::slice::from_ref(index), &child, false)?;
            candidate.commit(vars)?;
        }
        if matches!(&*candidate.value, JVal::Object(_))
            && let Some(selected) = candidate.property(&index.to_raw_string(true, false), vars, 0)?
        {
            return Ok(selected);
        }
        let index = index_key(&candidate.value, index)?;
        candidate.indexed(&index)
    }

    fn indexed(&self, index: &JVal) -> Result<Self, JqFault> {
        if let JVal::Object(entries) = &*self.value {
            if let JVal::Number(position, _) = index {
                return Ok(self.entry(*position as usize));
            }
            let name = index.to_raw_string(true, false);
            let found = entries.iter().rposition(|(key, _)| key == &name);
            return Ok(if let Some(position) = found {
                self.entry(position)
            } else {
                let mut selected = self.selected(JVal::Null, &index.to_raw_string(true, false), None);
                selected.missing = true;
                selected
            });
        }
        let index = index_key(&self.value, index)?;
        let value = super::jq_index::index_value(&self.value, &index)?.clone();
        let key = match (index.as_ref(), &*self.value) {
            (JVal::Str(key), _) => key.clone(),
            (JVal::Number(n, _), JVal::Array(items)) => {
                let offset = n.trunc();
                (if offset < 0.0 {
                    offset + items.len() as f64
                } else {
                    offset
                })
                .to_string()
            }
            _ => String::new(),
        };
        let mut selected = self.selected(value, &key, None);
        if matches!(&*self.value, JVal::Null)
            && let Some(source) = &selected.source
            && let Some((_, key)) = &mut source.borrow_mut().parent
        {
            *key = index.as_ref().clone();
        }
        selected.missing = matches!(&*selected.value, JVal::Null)
            && match &*self.value {
                JVal::Object(items) => !items.iter().any(|(name, _)| name == &key),
                JVal::Null => true,
                _ => false,
            };
        Ok(selected)
    }

    fn sliced(&self, start: &JVal, end: &JVal) -> Result<Self, JqFault> {
        let alias = self
            .style
            .as_ref()
            .is_some_and(|style| style.alias.is_some());
        let entries = match &*self.value {
            _ if alias => Some(&[][..]),
            JVal::Object(entries) => Some(entries.as_slice()),
            _ => None,
        };
        if let Some(entries) = entries {
            // Bounds address the key/value content; an omitted end uses pair count.
            let len = entries.len() * 2;
            let offset = |value: &JVal, default: usize, name: &str| {
                let n = match value {
                    JVal::Null => return Ok(default),
                    JVal::Number(n, _) if n.is_nan() => return Ok(default),
                    JVal::Number(n, _) if n.is_finite() => {
                        if name == "start" {
                            n.floor()
                        } else {
                            n.ceil()
                        }
                    }
                    _ => return Err(format!("slice {name} must be a finite number or null")),
                };
                Ok((if n < 0.0 { len as f64 + n } else { n }).clamp(0.0, len as f64) as usize)
            };
            let start = offset(start, 0, "start")?;
            let end = offset(end, entries.len(), "end")?.max(start);
            let mut values = Vec::with_capacity(end - start);
            let mut children = BTreeMap::new();
            for position in start..end {
                let (key, value) = &entries[position / 2];
                let style = self
                    .style
                    .as_ref()
                    .and_then(|style| style.children.get(key));
                let child_style = if position % 2 == 0 {
                    values.push(JVal::Str(key.clone()));
                    super::yq_style::Style::new(
                        style.and_then(|style| style.key_quote.get()),
                        None,
                        None,
                        None,
                        false,
                        BTreeMap::new(),
                        None,
                        None,
                        false,
                        None,
                        None,
                        None,
                        Vec::new(),
                        None,
                        None,
                        false,
                    )
                } else {
                    values.push(value.clone());
                    style.cloned()
                };
                if let Some(style) = child_style {
                    children.insert((position - start).to_string(), style);
                }
            }
            return Ok(Self {
                source: None,
                value: Rc::new(JVal::Array(values)),
                style: super::yq_style::Style::new(
                    None,
                    None,
                    None,
                    None,
                    false,
                    children,
                    None,
                    None,
                    false,
                    None,
                    None,
                    Some((if alias { "" } else { "!!map" }, String::new())),
                    Vec::new(),
                    None,
                    None,
                    false,
                ),
                parsed_children: false,
                scalar_text: None,
                root: false,
                ..self.clone()
            });
        }
        let value = super::jq_index::slice_value(&self.value, start, end)?;
        let style = if let (JVal::Array(before), JVal::Array(after), Some(style)) =
            (&*self.value, &value, &self.style)
        {
            let offset = match start {
                JVal::Number(n, _) if n.is_finite() => {
                    let n = n.floor();
                    (if n < 0.0 { before.len() as f64 + n } else { n })
                        .clamp(0.0, before.len() as f64) as usize
                }
                _ => 0,
            };
            let children = (0..after.len())
                .filter_map(|index| {
                    style
                        .children
                        .get(&(offset + index).to_string())
                        .map(|style| (index.to_string(), style.clone()))
                })
                .collect();
            super::yq_style::Style::new(
                None,
                None,
                None,
                None,
                style.flow.get(),
                children,
                None,
                None,
                false,
                None,
                style.custom_tag.clone(),
                style.typed.clone(),
                Vec::new(),
                None,
                None,
                style.tagged.get(),
            )
        } else {
            self.style.clone()
        };
        Ok(Self {
            source: None,
            value: Rc::new(value),
            style,
            parsed_children: false,
            scalar_text: None,
            root: false,
            ..self.clone()
        })
    }
}

type Flow = Result<ControlFlow<()>, JqFault>;
type Emit<'a> = dyn FnMut(Candidate) -> Flow + 'a;

// Native comma compares matching-list identity, not candidate values. Identity
// and variables reuse lists; selectors and comma itself produce fresh lists.
#[derive(PartialEq)]
enum MatchingList {
    Input,
    Variable(String),
    Fresh,
}

type Evaluation = Result<ControlFlow<(), MatchingList>, JqFault>;

pub(super) fn number(text: &str) -> Option<JVal> {
    if let Some(digits) = text.strip_prefix("0x").or_else(|| text.strip_prefix("0X")) {
        if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return None;
        }
        let integer = i64::from_str_radix(digits, 16).ok()?;
        return Some(JVal::Number(
            integer as f64,
            Some(std::sync::Arc::new(super::NumberText::YqHex {
                decimal: integer.to_string().into_boxed_str(),
                source: text.into(),
            })),
        ));
    }
    if !text.contains(['.', 'e', 'E']) {
        return super::jq_number::literal(text);
    }
    let value = text.parse::<f64>().ok().filter(|value| value.is_finite())?;
    let unsigned = text.strip_prefix('-').unwrap_or(text);
    let (coefficient, exponent) = unsigned
        .split_once(['e', 'E'])
        .map_or((unsigned, None), |(c, e)| (c, Some(e)));
    let (whole, fraction) = coefficient
        .split_once('.')
        .map_or((coefficient, None), |(w, f)| (w, Some(f)));
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let json = digits(whole)
        && (whole == "0" || !whole.starts_with('0'))
        && fraction.is_none_or(digits)
        && exponent.is_none_or(|e| digits(e.strip_prefix(['+', '-']).unwrap_or(e)));
    let spelling = if json {
        text.to_owned()
    } else if value.fract() == 0.0 {
        format!("{value:.1}")
    } else {
        value.to_string()
    };
    Some(JVal::Number(
        value,
        Some(std::sync::Arc::new(super::NumberText::Literal(
            spelling.into_boxed_str(),
        ))),
    ))
}

// Addition dispatches on the YAML node kind, not an alias's resolved value.
fn alias_addition(
    left: &Candidate,
    right: &Candidate,
    limit: usize,
) -> Result<Option<Candidate>, JqFault> {
    let mut result = if left
        .style
        .as_ref()
        .is_some_and(|style| style.alias.is_some())
    {
        left.clone()
    } else if right
        .style
        .as_ref()
        .is_some_and(|style| style.alias.is_some())
    {
        let mut right = right.clone();
        aliases::retain_source(left, &mut right);
        match &*left.value {
            JVal::Null => Candidate {
                source: right.source.clone(),
                value: right.value.clone(),
                style: right.style.clone(),
                scalar_text: right.scalar_text.clone(),
                ..left.clone()
            },
            JVal::Array(items) => {
                let mut remaining = limit;
                charge(&left.value, &mut remaining)?;
                charge(&right.value, &mut remaining)?;
                let result =
                    left.assign(&[JVal::Number(items.len() as f64, None)], &right, false)?;
                if items.is_empty()
                    && let Some(style) = &result.style
                {
                    style.flow.set(false);
                }
                result
            }
            _ => {
                return Err(format!(
                    " ({}) cannot be added to a {} ({})",
                    right.nice_path(),
                    super::yq_tag(&left.value),
                    left.nice_path(),
                )
                .into());
            }
        }
    } else {
        if matches!(&*right.value, JVal::Null)
            && let JVal::Str(text) = &*left.value
            && left.style.as_ref().is_some_and(|style| style.custom_tag.is_some())
        {
            let tag = custom_numeric_tag(text).unwrap_or(match text.as_str() {
                "true" | "True" | "TRUE" | "false" | "False" | "FALSE" => "!!bool",
                "" | "~" | "null" | "Null" | "NULL" => "!!null",
                _ => "!!str",
            });
            if tag != "!!str" {
                return Err(format!("{tag} cannot be added to !!null").into());
            }
        }
        return Ok(None);
    };
    aliases::retain_source(
        &Candidate {
            source: None,
            ..result.clone()
        },
        &mut result,
    );
    result.source = None;
    result.root = false;
    result.missing = false;
    let mut remaining = limit;
    charge(&result.value, &mut remaining)?;
    if result
        .style
        .as_ref()
        .is_some_and(|style| style.bytes > remaining)
    {
        return Err(JqFault::Limit("maxMemoryBytes"));
    }
    Ok(Some(result))
}

fn arithmetic_style(
    left: &Candidate,
    right: &Candidate,
    op: &str,
    value: &JVal,
) -> Result<Option<Rc<super::yq_style::Style>>, JqFault> {
    if op == "+"
        && let JVal::Array(items) = &*left.value
    {
        let source = left.style.as_deref();
        let mut children = source.map_or_else(BTreeMap::new, |style| style.children.clone());
        match &*right.value {
            JVal::Array(_) => {
                if let Some(style) = &right.style {
                    for (index, child) in &style.children {
                        if let Ok(index) = index.parse::<usize>() {
                            children.insert((items.len() + index).to_string(), child.clone());
                        }
                    }
                }
            }
            JVal::Null => {}
            _ => {
                let mut child = right.style.clone();
                if !items.is_empty() {
                    let first = source
                        .and_then(|style| style.children.get("0"))
                        .map(Rc::as_ref);
                    let rhs = right.style.as_deref();
                    let tagged = first.is_some_and(|style| {
                        style.string_tagged.get()
                            || style.typed.is_some()
                            || style
                                .float
                                .as_ref()
                                .is_some_and(|scalar| scalar.tagged.get())
                    });
                    let float = rhs
                        .and_then(|style| style.float.clone())
                        .or_else(|| {
                            (tagged && super::yq_tag(&right.value) == "!!float").then(|| {
                                super::yq_style::ScalarStyle {
                                    tagged: std::cell::Cell::new(true),
                                    text: right.scalar_spelling().map_or_else(
                                        || right.value.to_raw_string(true, false),
                                        str::to_owned,
                                    ),
                                }
                            })
                        })
                        .inspect(|scalar| scalar.tagged.set(tagged));
                    child = super::yq_style::Style::new(
                        first.and_then(|style| style.quote.get()),
                        None,
                        rhs.and_then(|style| style.alias.clone()),
                        rhs.and_then(|style| style.anchor.clone()),
                        first.is_some_and(|style| style.flow.get()),
                        rhs.map_or_else(BTreeMap::new, |style| style.children.clone()),
                        float,
                        None,
                        tagged && matches!(&*right.value, JVal::Str(_)),
                        first.and_then(|style| style.block.get()),
                        rhs.and_then(|style| style.custom_tag.clone()),
                        (tagged && matches!(super::yq_tag(&right.value), "!!int" | "!!bool")).then(
                            || {
                                (
                                    super::yq_tag(&right.value),
                                    right.value.to_raw_string(true, false),
                                )
                            },
                        ),
                        rhs.map_or_else(Vec::new, |style| style.keys.clone()),
                        rhs.and_then(|style| style.scalar_text.clone()),
                        rhs.and_then(|style| style.line_comment.clone()),
                        tagged,
                    );
                }
                if let Some(child) = child {
                    children.insert(items.len().to_string(), child);
                }
            }
        }
        return Ok(super::yq_style::Style::new(
            None,
            None,
            None,
            source.and_then(|style| style.anchor.clone()),
            !items.is_empty() && source.is_some_and(|style| style.flow.get()),
            children,
            None,
            None,
            false,
            None,
            source.and_then(|style| style.custom_tag.clone()),
            None,
            Vec::new(),
            None,
            None,
            source.is_some_and(|style| style.tagged.get()),
        ));
    }
    if op == "*"
        && matches!(
            (&*left.value, &*right.value),
            (JVal::Array(_), JVal::Array(_))
        )
    {
        let source = right.style.as_deref();
        let left_alias = left
            .style
            .as_ref()
            .is_some_and(|style| style.alias.is_some());
        let right_alias = source.is_some_and(|style| style.alias.is_some());
        if left_alias || right_alias {
            return Err(format!(
                "cannot multiply {} with {}",
                if left_alias { "" } else { "!!seq" },
                if right_alias { "" } else { "!!seq" },
            )
            .into());
        }
        return Ok(super::yq_style::Style::new(
            None,
            None,
            source.and_then(|style| style.alias.clone()),
            source.and_then(|style| style.anchor.clone()),
            left.style.as_ref().is_some_and(|style| style.flow.get())
                || source.is_some_and(|style| style.flow.get()),
            source.map_or_else(BTreeMap::new, |style| style.children.clone()),
            None,
            None,
            false,
            None,
            left.style
                .as_ref()
                .and_then(|style| style.custom_tag.clone()),
            None,
            Vec::new(),
            None,
            None,
            left.style.as_ref().is_some_and(|style| style.tagged.get()),
        ));
    }
    if op == "+"
        && matches!(value, JVal::Str(_))
        && !matches!(&*left.value, JVal::Null)
        && !matches!(&*right.value, JVal::Null)
    {
        let source = left.style.as_deref();
        return Ok(super::yq_style::Style::new(
            source.and_then(|style| style.quote.get()),
            source.and_then(|style| style.key_quote.get()),
            None,
            source.and_then(|style| style.anchor.clone()),
            false,
            BTreeMap::new(),
            None,
            None,
            source.is_some_and(|style| {
                style.string_tagged.get()
                    || style.custom_tag.is_some()
                    || style.typed.is_some()
                    || style
                        .float
                        .as_ref()
                        .is_some_and(|scalar| scalar.tagged.get())
            }),
            source.and_then(|style| style.block.get()),
            None,
            None,
            Vec::new(),
            None,
            None,
            source.is_some_and(|style| style.tagged.get()),
        ));
    }
    let source = if matches!(op, "+" | "-") && matches!(&*left.value, JVal::Null)
        || op == "*"
            && (matches!(&*right.value, JVal::Str(_))
                || matches!(&*left.value, JVal::Null)
                    && matches!(&*right.value, JVal::Array(_) | JVal::Object(_)))
    {
        right
    } else {
        left
    };
    Ok(source.style.as_ref().and_then(|style| {
        if op == "*" && matches!(&*left.value, JVal::Null) {
            style.merged_into_null(value)
        } else {
            style.updated(&source.value, value).inspect(|updated| {
                if style.typed.as_ref().is_some_and(|(tag, _)| *tag == "!!int")
                    && super::yq_tag(value) == "!!int"
                {
                    updated.quote.set(style.quote.get());
                }
            })
        }
    }))
}

// Keep yq numeric temporaries out of recursive jq evaluator frames.
#[inline(never)]
pub(super) fn arithmetic(
    left: &JVal,
    right: &JVal,
    op: &str,
    limit: usize,
    paths: (&str, &str),
    spelling: (Option<&str>, Option<&str>),
) -> Result<JVal, JqFault> {
    if op == "+"
        && let JVal::Array(items) = left
    {
        let members = match right {
            JVal::Array(items) => items.as_slice(),
            JVal::Null => &[],
            other => std::slice::from_ref(other),
        };
        let mut remaining = limit;
        charge(left, &mut remaining)?;
        for member in members {
            charge(member, &mut remaining)?;
        }
        let mut result = items.clone();
        result.extend_from_slice(members);
        return Ok(JVal::Array(result));
    }
    let op = if op.starts_with('*') { "*" } else { op };
    let left_collection = matches!(left, JVal::Array(_) | JVal::Object(_));
    let right_collection = matches!(right, JVal::Array(_) | JVal::Object(_));
    if op == "+"
        && !matches!(left, JVal::Null | JVal::Array(_))
        && (left_collection || right_collection)
        && !matches!((left, right), (JVal::Object(_), JVal::Object(_)))
    {
        return Err(format!(
            "{} ({}) cannot be added to a {} ({})",
            super::yq_tag(right),
            paths.1,
            super::yq_tag(left),
            paths.0
        )
        .into());
    }
    if op == "-" && !matches!(left, JVal::Null) {
        if matches!(left, JVal::Object(_)) {
            return Err("maps not yet supported for subtraction".into());
        }
        if (left_collection || right_collection)
            && !matches!((left, right), (JVal::Array(_), JVal::Array(_)))
        {
            return Err(format!(
                "{} ({}) cannot be subtracted from {}",
                super::yq_tag(right),
                paths.1,
                super::yq_tag(left)
            )
            .into());
        }
        if matches!(left, JVal::Str(_)) {
            return Err("strings cannot be subtracted".into());
        }
        if !left_collection && !matches!((left, right), (JVal::Number(_, _), JVal::Number(_, _))) {
            return Err(format!(
                "{} cannot be added to {}",
                super::yq_tag(left),
                super::yq_tag(right)
            )
            .into());
        }
    }
    if op == "+"
        && matches!(
            (left, right),
            (JVal::Bool(_), JVal::Bool(_) | JVal::Number(_, _))
                | (JVal::Number(_, _), JVal::Bool(_))
        )
    {
        return Err(format!(
            "{} cannot be added to {}",
            super::yq_tag(left),
            super::yq_tag(right)
        )
        .into());
    }
    if op == "*"
        && !matches!(right, JVal::Null)
        && !matches!(
            (left, right),
            (JVal::Number(_, _), JVal::Number(_, _) | JVal::Str(_))
                | (JVal::Str(_), JVal::Number(_, _))
                | (JVal::Array(_), JVal::Array(_))
                | (JVal::Object(_), JVal::Object(_))
                | (JVal::Null, JVal::Array(_) | JVal::Object(_))
        )
    {
        return Err(format!(
            "cannot multiply {} with {}",
            super::yq_tag(left),
            super::yq_tag(right)
        )
        .into());
    }
    if op == "+"
        && matches!(
            (left, right),
            (JVal::Str(_), JVal::Number(_, _) | JVal::Bool(_))
                | (JVal::Number(_, _) | JVal::Bool(_), JVal::Str(_))
        )
    {
        let left = spelling
            .0
            .map_or_else(|| left.to_raw_string(true, false), str::to_owned);
        let right = spelling
            .1
            .map_or_else(|| right.to_raw_string(true, false), str::to_owned);
        if left
            .len()
            .checked_add(right.len())
            .is_none_or(|bytes| bytes > limit)
        {
            return Err(JqFault::Limit("maxMemoryBytes"));
        }
        return Ok(JVal::Str(left + &right));
    }
    if op == "+" && matches!(right, JVal::Null) {
        match left {
            JVal::Object(_) => {
                return Err(format!(
                    "!!null ({}) cannot be added to a !!map ({})",
                    paths.1, paths.0
                )
                .into());
            }
            JVal::Bool(_) | JVal::Number(_, _) => {
                return Err(format!("{} cannot be added to !!null", super::yq_tag(left)).into());
            }
            _ => {}
        }
    }
    if op == "-" && matches!(left, JVal::Null) {
        return Ok(right.clone());
    }
    if op == "*" {
        if matches!(right, JVal::Null) {
            return Ok(left.clone());
        }
        if matches!((left, right), (JVal::Array(_), JVal::Array(_))) {
            return Ok(right.clone());
        }
        if matches!(left, JVal::Null) {
            return if matches!(right, JVal::Array(_) | JVal::Object(_)) {
                Ok(right.clone())
            } else {
                Err(format!("cannot multiply !!null with {}", super::yq_tag(right)).into())
            };
        }
    }
    if op == "*"
        && let (JVal::Str(_), count @ JVal::Number(n, text))
        | (count @ JVal::Number(n, text), JVal::Str(_)) = (left, right)
    {
        if super::yq_tag(count) != "!!int" {
            return Err(format!(
                "cannot multiply {} with {}",
                super::yq_tag(left),
                super::yq_tag(right)
            )
            .into());
        }
        if let Some(error) = text.as_ref().and_then(|text| hex_integer_error(text)) {
            return Err(error.into());
        }
        let text = text
            .as_ref()
            .map(|text| text.text().to_owned())
            .unwrap_or_else(|| n.to_string());
        let count = text.parse::<i64>().map_err(|_| {
            format!(
                "strconv.ParseInt: parsing {}: value out of range",
                JVal::Str(text.clone()).to_json_string(true, false, 0)
            )
        })?;
        if count < 0 {
            return Err(format!("cannot repeat string by a negative number ({count})").into());
        }
    }
    if let (JVal::Number(a, a_text), JVal::Number(b, b_text)) = (left, right) {
        if op == "/" || super::yq_tag(left) == "!!float" || super::yq_tag(right) == "!!float" {
            for text in [a_text, b_text].into_iter().flatten() {
                parse_scalar_float(match text.as_ref() {
                    super::NumberText::YqHex { source, .. } | super::NumberText::YqOctal { source, .. } => source,
                    _ => text.text(),
                })?;
            }
        } else if matches!(op, "+" | "-" | "*" | "%") {
            for text in [a_text, b_text].into_iter().flatten() {
                if let Some(error) = hex_integer_error(text) {
                    return Err(error.into());
                }
            }
            let a = a_text
                .as_ref()
                .map(|text| text.text().to_owned())
                .unwrap_or_else(|| a.to_string());
            let b = b_text
                .as_ref()
                .map(|text| text.text().to_owned())
                .unwrap_or_else(|| b.to_string());
            if let (Ok(a), Ok(b)) = (a.parse::<i64>(), b.parse::<i64>()) {
                let integer = match op {
                    "+" => a.checked_add(b),
                    "-" => a.checked_sub(b),
                    "*" => a.checked_mul(b),
                    "%" if b != 0 => Some(a.wrapping_rem(b)),
                    _ => return super::apply_jq_arith(left, right, op, limit),
                }
                .ok_or_else(|| format!("{a} {op} {b} overflows int64"))?;
                let decimal = integer.to_string().into_boxed_str();
                let text = if a_text
                    .as_ref()
                    .is_some_and(|text| matches!(text.as_ref(), super::NumberText::YqHex { .. }))
                {
                    let sign = if integer < 0 { "-" } else { "" };
                    super::NumberText::YqHex {
                        decimal,
                        source: format!("0x{sign}{:X}", integer.unsigned_abs()).into_boxed_str(),
                    }
                } else if a_text
                    .as_ref()
                    .is_some_and(|text| matches!(text.as_ref(), super::NumberText::YqOctal { .. }))
                {
                    let sign = if integer < 0 { "-" } else { "" };
                    super::NumberText::YqOctal {
                        decimal,
                        source: format!("0o{sign}{:o}", integer.unsigned_abs()).into_boxed_str(),
                    }
                } else {
                    super::NumberText::Literal(decimal)
                };
                return Ok(JVal::Number(
                    integer as f64,
                    Some(std::sync::Arc::new(text)),
                ));
            }
        }
    }
    let result = super::apply_jq_arith(left, right, op, limit)?;
    if let JVal::Number(value, _) = &result
        && matches!(left, JVal::Number(_, _))
        && matches!(right, JVal::Number(_, _))
        && (op == "/" || super::yq_tag(left) == "!!float" || super::yq_tag(right) == "!!float")
    {
        return Ok(JVal::Number(
            *value,
            Some(std::sync::Arc::new(super::NumberText::YqFloat(
                (if value.is_nan() {
                    "NaN".to_owned()
                } else if *value == f64::INFINITY {
                    "+Inf".to_owned()
                } else if *value == f64::NEG_INFINITY {
                    "-Inf".to_owned()
                } else {
                    let scientific = format!("{value:e}");
                    let (coefficient, exponent) = scientific.split_once('e').unwrap();
                    let exponent = exponent.parse::<i32>().unwrap();
                    if (-4..6).contains(&exponent) {
                        value.to_string()
                    } else {
                        format!("{coefficient}e{exponent:+03}")
                    }
                })
                .into_boxed_str(),
            ))),
        ));
    }
    Ok(result)
}

pub(super) fn parse_json(input: &str) -> Result<Vec<JVal>, String> {
    let mut parser = super::jq_json::Parser::new(false, 1, 0);
    parser.yq = true;
    let mut values = Vec::new();
    for byte in input.bytes() {
        parser.feed(byte).map_err(str::to_owned)?;
        values.extend(parser.events.drain(..));
    }
    parser.finish(false, true).map_err(str::to_owned)?;
    values.extend(parser.events);
    Ok(values)
}

pub(super) fn visit(
    expression: &str,
    input: &JVal,
    vars: &JqScope<'_>,
    emit: &mut dyn FnMut(JVal) -> Flow,
) -> Flow {
    let yq = vars.yq.expect("yq sequence context");
    let (documents, first_document) = if yq.eval_all {
        let JVal::Array(documents) = input else {
            return Err("expected slurped yq documents".into());
        };
        (documents.as_slice(), 0)
    } else {
        (std::slice::from_ref(input), yq.next.get().saturating_sub(1))
    };
    let mut remaining = vars.max_value_bytes;
    let mut candidates = Vec::new();
    for (index, value) in documents.iter().enumerate() {
        let document = first_document + index;
        // YAML tags can carry numeric type information absent from the JSON input.
        let value = yq
            .docs
            .get(document)
            .and_then(|meta| meta.value.as_ref())
            .cloned()
            .unwrap_or_else(|| Rc::new(value.clone()));
        charge(&value, &mut remaining)?;
        let style = yq
            .docs
            .get(document)
            .and_then(|meta| meta.node_styles.clone());
        remaining = remaining
            .checked_sub(style.as_ref().map_or(0, |style| style.bytes))
            .ok_or(JqFault::Limit("maxMemoryBytes"))?;
        let candidate = Candidate {
            source: None,
            value,
            path: Vec::new(),
            key_node: None,
            key_parsed: false,
            key_quote: None,
            key: None,
            missing: false,
            document: Some(document),
            root: true,
            parsed_children: true,
            origin: document,
            style,
            scalar_text: yq
                .docs
                .get(document)
                .and_then(|meta| meta.scalar_text.as_deref())
                .map(Rc::from),
        };
        candidates.push(candidate.current());
    }
    let next_document = yq.next.get();
    let result = (|| {
        let (output, _) = collect(expression, &candidates, vars, &BTreeMap::new())?;
        for candidate in output {
            let candidate = candidate.current();
            let mut remaining = yq.remaining_output_bytes.get();
            let candidate = if yq.json_output {
                explode::expand(&candidate, vars, &mut remaining, 0)?
            } else {
                candidate
            };
            let qualified = candidate
                .style
                .as_ref()
                .is_some_and(|style| style.custom_tag.is_some())
                || candidate
                    .style
                    .as_ref()
                    .and_then(|style| style.typed.as_ref())
                    .filter(|(tag, _)| *tag == "!!bool")
                    .map_or_else(|| candidate.value.is_truthy(), |(_, text)| text != "false");
            yq.any_truthy.set(yq.any_truthy.get() || qualified);
            let value = &*candidate.value;
            charge(value, &mut remaining)?;
            for key in &candidate.path {
                charge(key, &mut remaining)?;
            }
            remaining = remaining
                .checked_sub(size_of::<Candidate>())
                .and_then(|remaining| {
                    remaining
                        .checked_sub(candidate.scalar_text.as_ref().map_or(0, |text| text.len()))
                })
                .and_then(|remaining| {
                    remaining.checked_sub(candidate.style.as_ref().map_or(0, |style| style.bytes))
                })
                .ok_or(JqFault::Limit("maxMemoryBytes"))?;
            if yq.yaml_indent > 2 {
                charge_yaml_padding(&value, 0, yq.yaml_indent, &mut remaining)?;
            }
            yq.remaining_output_bytes.set(remaining);
            let output = if yq.json_output
                && (!yq.unwrap_scalar || matches!(value, JVal::Array(_) | JVal::Object(_)))
            {
                let output = json_value(value.clone(), candidate.style.as_deref())
                    .map_err(|error| JqFault::Halt(1, format!("Error: {error}\n")))?;
                if let Some(error) = json_number_error(&output, 0) {
                    return Err(JqFault::Halt(1, format!("Error: {error}\n")));
                }
                output
            } else if yq.json_output
                && yq.unwrap_scalar
                && !matches!(value, JVal::Array(_) | JVal::Object(_))
                && let Some(text) = candidate.style.as_ref().and_then(|style| {
                    style
                        .typed
                        .as_ref()
                        .map(|(_, text)| text)
                        .or_else(|| style.float.as_ref().map(|scalar| &scalar.text))
                        .or_else(|| style.null.as_ref().map(|scalar| &scalar.text))
                })
            {
                JVal::Str(text.clone())
            } else {
                value.clone()
            };
            if !yq.json_output
                && (!yq.unwrap_scalar || matches!(value, JVal::Array(_) | JVal::Object(_)))
                && let Some(style) = &candidate.style
            {
                style.validate_anchors()?;
            }
            yq.output_candidates.borrow_mut().push(candidate);
            let result = emit(output);
            if result.is_err() {
                yq.output_candidates.borrow_mut().pop();
            }
            if result?.is_break() {
                return Ok(ControlFlow::Break(()));
            }
        }
        Ok(ControlFlow::Continue(()))
    })();
    yq.next.set(next_document);
    result.map(|flow| flow.map_continue(|_| ()))
}

pub(super) fn split_name(
    expression: &str,
    input: &Candidate,
    vars: &JqScope<'_>,
    index: usize,
) -> Result<String, JqFault> {
    let index = Candidate {
        source: None,
        value: Rc::new(JVal::Number(index as f64, None)),
        path: Vec::new(),
        key_node: None,
        key_parsed: false,
        key_quote: None,
        key: None,
        parsed_children: false,
        missing: false,
        document: None,
        root: false,
        origin: 0,
        scalar_text: None,
        style: None,
    };
    let candidates = collect(
        expression,
        std::slice::from_ref(input),
        vars,
        &BTreeMap::from([("index".into(), index)]),
    )?
    .0;
    Ok(candidates.first().map_or_else(String::new, |candidate| {
        candidate
            .scalar_spelling()
            .map(str::to_owned)
            .unwrap_or_else(|| match &*candidate.value {
                JVal::Array(_) | JVal::Object(_) => String::new(),
                value => value.to_raw_string(true, false),
            })
    }))
}

pub(super) fn custom_numeric_tag(source: &str) -> Option<&'static str> {
    if matches!(
        source,
        "-0" | ".inf"
            | ".Inf"
            | ".INF"
            | "+.inf"
            | "+.Inf"
            | "+.INF"
            | "-.inf"
            | "-.Inf"
            | "-.INF"
            | ".nan"
            | ".NaN"
            | ".NAN"
    ) {
        return Some("!!float");
    }
    if !source.starts_with(|c: char| c.is_ascii_digit() || matches!(c, '+' | '-' | '.')) {
        return None;
    }
    let clean = source.replace('_', "");
    let digits = clean.strip_prefix(['+', '-']).unwrap_or(&clean);
    let (digits, radix) = [(["0x", "0X"], 16), (["0b", "0B"], 2), (["0o", "0O"], 8)]
        .into_iter()
        .find_map(|(prefixes, radix)| {
            prefixes
                .into_iter()
                .find_map(|prefix| digits.strip_prefix(prefix).map(|digits| (digits, radix)))
        })
        .unwrap_or((
            digits,
            if digits.len() > 1 && digits.starts_with('0') {
                8
            } else {
                10
            },
        ));
    if let Ok(integer) = u64::from_str_radix(digits, radix)
        && (!clean.starts_with('-') || integer <= 1_u64 << 63)
    {
        return Some("!!int");
    }
    if source.starts_with('.') {
        let bytes = source.as_bytes();
        for (index, byte) in bytes.iter().enumerate() {
            if *byte == b'_'
                && (!index
                    .checked_sub(1)
                    .and_then(|index| bytes.get(index))
                    .is_some_and(u8::is_ascii_digit)
                    || !bytes.get(index + 1).is_some_and(u8::is_ascii_digit))
            {
                return Some("!!str");
            }
        }
    }
    Some(if clean.parse::<f64>().is_ok_and(f64::is_finite) {
        "!!float"
    } else {
        "!!str"
    })
}

fn hex_float(text: &str) -> Option<f64> {
    let negative = text.starts_with('-');
    let unsigned = text.strip_prefix(['+', '-']).unwrap_or(text);
    let body = unsigned
        .strip_prefix("0x")
        .or_else(|| unsigned.strip_prefix("0X"))?;
    let (mantissa, exponent) = body.split_once(['p', 'P'])?;
    let exponent_digits = exponent.strip_prefix(['+', '-']).unwrap_or(exponent);
    if exponent_digits.is_empty() || !exponent_digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let exponent = exponent
        .parse::<i64>()
        .unwrap_or(if exponent.starts_with('-') {
            i64::MIN
        } else {
            i64::MAX
        });
    let (whole, fraction) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    if whole.is_empty() && fraction.is_empty()
        || !whole
            .bytes()
            .chain(fraction.bytes())
            .all(|byte| byte.is_ascii_hexdigit())
    {
        return None;
    }
    let digits = format!("{whole}{fraction}");
    let digits = digits.trim_start_matches('0');
    if digits.is_empty() {
        return Some(if negative { -0.0 } else { 0.0 });
    }
    let first = digits.chars().next()?.to_digit(16)?;
    let bits = (digits.len() as i64 - 1) * 4 + i64::from(32 - first.leading_zeros());
    let exponent = exponent.saturating_sub(fraction.len() as i64 * 4);
    let highest = exponent.saturating_add(bits - 1);
    if highest > 1023 {
        return Some(if negative {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        });
    }
    if highest < -1075 {
        return Some(if negative { -0.0 } else { 0.0 });
    }
    let keep = 53.min(highest + 1075);
    let mut rounded = 0_u64;
    let mut position = 0;
    let mut started = false;
    let mut round = false;
    let mut sticky = false;
    for digit in digits.chars() {
        let digit = digit.to_digit(16)?;
        for offset in (0..4).rev() {
            let bit = digit >> offset & 1;
            if !started && bit == 0 {
                continue;
            }
            started = true;
            if position < keep {
                rounded = rounded * 2 + u64::from(bit);
            } else if position == keep {
                round = bit != 0;
            } else {
                sticky |= bit != 0;
            }
            position += 1;
        }
    }
    if round && (sticky || rounded & 1 != 0) {
        rounded += 1;
    }
    let scale = exponent + (bits - keep).max(0);
    let power = if scale < -1022 {
        f64::from_bits(1_u64 << (scale + 1074))
    } else {
        f64::from_bits(((scale + 1023) as u64) << 52)
    };
    let result = rounded as f64 * power;
    Some(if negative { -result } else { result })
}

fn integer(text: &str) -> Result<JVal, String> {
    let clean = text.replace('_', "");
    let digits = clean.strip_prefix(['+', '-']).unwrap_or(&clean);
    let (digits, radix) = digits
        .strip_prefix("0x")
        .or_else(|| digits.strip_prefix("0X"))
        .map(|digits| (digits, 16))
        .or_else(|| digits.strip_prefix("0o").map(|digits| (digits, 8)))
        .unwrap_or((digits, 10));
    let parsed = format!(
        "{}{digits}",
        if clean.starts_with('-') {
            "-"
        } else if clean.starts_with('+') {
            "+"
        } else {
            ""
        }
    );
    let integer = i64::from_str_radix(&parsed, radix).map_err(|cause| {
        let overflow = matches!(
            cause.kind(),
            std::num::IntErrorKind::PosOverflow | std::num::IntErrorKind::NegOverflow
        );
        format!(
            "strconv.ParseInt: parsing {}: {}",
            JVal::Str(parsed.clone()).to_json_string(true, false, 0),
            if overflow {
                "value out of range"
            } else {
                "invalid syntax"
            },
        )
    })?;
    Ok(JVal::Number(
        integer as f64,
        Some(std::sync::Arc::new(if radix == 8 {
            super::NumberText::YqOctal {
                decimal: integer.to_string().into_boxed_str(),
                source: text.into(),
            }
        } else {
            super::NumberText::Literal(integer.to_string().into_boxed_str())
        })),
    ))
}

fn parse_scalar_float(text: &str) -> Result<f64, String> {
    let special = text.to_ascii_lowercase();
    match special.as_str() {
        "nan" => return Ok(f64::NAN),
        "inf" | "+inf" | "infinity" | "+infinity" => return Ok(f64::INFINITY),
        "-inf" | "-infinity" => return Ok(f64::NEG_INFINITY),
        _ => {}
    }
    let error = |reason: &str| format!(
        "strconv.ParseFloat: parsing {}: {reason}",
        JVal::Str(text.to_owned()).to_json_string(true, false, 0),
    );
    let clean = text.replace('_', "");
    let hex = hex_float(&clean);
    let exponent_at = text.find(['p', 'P']).unwrap_or(0);
    let bytes = text.as_bytes();
    for (index, byte) in bytes.iter().enumerate() {
        if *byte != b'_' {
            continue;
        }
        let digit = |byte: &u8| {
            if hex.is_some() && index < exponent_at {
                byte.is_ascii_hexdigit()
            } else {
                byte.is_ascii_digit()
            }
        };
        let prefix = hex.is_some()
            && matches!(
                text[..index]
                    .strip_prefix(['+', '-'])
                    .unwrap_or(&text[..index]),
                "0x" | "0X"
            );
        if (!prefix
            && !index
                .checked_sub(1)
                .and_then(|index| bytes.get(index))
                .is_some_and(digit))
            || !bytes.get(index + 1).is_some_and(digit)
        {
            return Err(error("invalid syntax"));
        }
    }
    let number = hex
        .map(Ok)
        .unwrap_or_else(|| clean.parse::<f64>())
        .map_err(|_| error("invalid syntax"))?;
    if !number.is_finite() {
        return Err(error("value out of range"));
    }
    Ok(number)
}

fn scalar_json(text: &str, tag: &str, depth: usize, custom: bool) -> Result<JVal, String> {
    let mut value = JVal::Str(text.to_owned());
    match tag {
        "!!null" => value = JVal::Null,
        // Truthiness is evaluated against the original custom tag.
        "!!bool" => {
            value = JVal::Bool(
                custom
                    || ["y", "yes", "on", "true"]
                        .iter()
                        .any(|word| text.eq_ignore_ascii_case(word)),
            )
        }
        "!!int" => {
            value = integer(text).map_err(|error| {
                format!(
                    "{}{error}",
                    "json: error calling MarshalJSON for type *yqlib.CandidateNode: "
                        .repeat(depth + 1)
                )
            })?;
        }
        "!!float" => {
            let special = text.to_ascii_lowercase();
            if matches!(
                special.as_str(),
                "nan" | "inf" | "+inf" | "-inf" | "infinity" | "+infinity" | "-infinity"
            ) {
                return Err(format!(
                    "{}json: unsupported value: {}",
                    "json: error calling MarshalJSON for type *yqlib.CandidateNode: "
                        .repeat(depth + 1),
                    if special == "nan" {
                        "NaN"
                    } else if text.starts_with('-') {
                        "-Inf"
                    } else {
                        "+Inf"
                    }
                ));
            }
            let number = parse_scalar_float(text).map_err(|error| format!(
                "{}{error}",
                "json: error calling MarshalJSON for type *yqlib.CandidateNode: ".repeat(depth + 1),
            ))?;
            let spelling = if text.contains(['.', 'e', 'E'])
                && mcp_protocol_rust::json::parse(text.as_bytes(), Default::default()).is_ok()
            {
                text.to_owned()
            } else {
                let mut spelling = number.to_string();
                if !spelling.contains('.') {
                    spelling.push_str(".0");
                }
                spelling
            };
            value = JVal::Number(
                number,
                Some(std::sync::Arc::new(super::NumberText::Literal(
                    spelling.into_boxed_str(),
                ))),
            );
        }
        _ => {}
    }
    Ok(value)
}

pub(super) fn json_value(
    mut value: JVal,
    style: Option<&super::yq_style::Style>,
) -> Result<JVal, String> {
    fn convert(
        value: &mut JVal,
        style: Option<&super::yq_style::Style>,
        depth: usize,
    ) -> Result<(), String> {
        let typed = style.and_then(|style| {
            style
                .typed
                .as_ref()
                .map(|(tag, text)| (*tag, text.as_str()))
                .or_else(|| {
                    style
                        .float
                        .as_ref()
                        .map(|scalar| ("!!float", scalar.text.as_str()))
                })
        });
        if !matches!(value, JVal::Array(_) | JVal::Object(_)) {
            if style.is_some_and(|style| style.custom_tag.is_some()) {
                // Assignment keeps the target custom tag and the source scalar text.
                *value = JVal::Str(
                    typed
                        .map(|(_, text)| text.to_owned())
                        .or_else(|| {
                            style
                                .and_then(|style| style.null.as_ref())
                                .map(|scalar| scalar.text.clone())
                        })
                        .unwrap_or_else(|| value.to_raw_string(true, false)),
                );
            } else if let Some((tag, text)) = typed {
                *value = scalar_json(text, tag, depth, false)?;
                return Ok(());
            }
        }
        match value {
            // Expression -0 is an integer: keep its YAML spelling, but emit JSON 0.
            JVal::Number(_, Some(text)) if matches!(text.as_ref(), super::NumberText::Literal(source) if source.as_ref() == "-0") =>
            {
                *value = JVal::Number(0.0, None);
            }
            JVal::Str(text)
                if style.is_some_and(|style| style.custom_tag.is_some()) && !text.is_empty() =>
            {
                use config_mutations_rust::{
                    value::Value,
                    yaml::document::{self, Kind},
                };
                if text.trim().is_empty() {
                    *value = JVal::Null;
                    return Ok(());
                }
                let source: Vec<_> = text.encode_utf16().collect();
                let syntax = document::scan(&source).or_else(|error| {
                    if error.reason == "Multiple YAML documents are not supported" {
                        document::scan(&source[..error.offset])
                    } else {
                        Err(error)
                    }
                });
                let Ok(syntax) = syntax else { return Ok(()) };
                let root = &syntax.nodes[syntax.root];
                if root.kind != Kind::Scalar {
                    return Ok(());
                }
                let inferred = if let Some(tag) = &root.tag {
                    String::from_utf16_lossy(tag).replace("tag:yaml.org,2002:", "!!")
                } else if !root.quoted
                    && root.block.is_none()
                    && let Some(tag) = custom_numeric_tag(&String::from_utf16_lossy(&root.text))
                {
                    tag.to_owned()
                } else {
                    match &root.scalar {
                        Some(Value::Null) => "!!null".to_owned(),
                        Some(Value::Bool(_)) => "!!bool".to_owned(),
                        Some(Value::Number(n)) if !n.is_finite() => "!!float".to_owned(),
                        Some(Value::Number(_)) => super::yq_tag(&super::parse_yaml_scalar(
                            &String::from_utf16_lossy(&root.text),
                            &mut BTreeMap::new(),
                        ))
                        .to_owned(),
                        _ if root.text.is_empty()
                            && !root.quoted
                            && root.block.is_none()
                            && !text.starts_with('\u{feff}') =>
                        {
                            "!!null".to_owned()
                        }
                        _ => "!!str".to_owned(),
                    }
                };
                *value = scalar_json(text, &inferred, depth, true)?;
            }
            JVal::Array(items) => {
                for (index, item) in items.iter_mut().enumerate() {
                    convert(
                        item,
                        style.and_then(|style| {
                            style.children.get(&index.to_string()).map(Rc::as_ref)
                        }),
                        depth + 1,
                    )?;
                }
            }
            JVal::Object(items) => {
                for (index, (key, item)) in items.iter_mut().enumerate() {
                    convert(
                        item,
                        style.and_then(|style| style.entry_style(key, index).map(Rc::as_ref)),
                        depth + 1,
                    )?;
                }
            }
            _ => {}
        }
        Ok(())
    }
    convert(&mut value, style, 0)?;
    Ok(value)
}

fn hex_integer_error(text: &super::NumberText) -> Option<String> {
    if let super::NumberText::YqHex { decimal, source } = text
        && decimal.parse::<i64>().is_err()
    {
        let digits = source
            .replacen("0x", "", 1)
            .replacen("0X", "", 1)
            .replace('_', "");
        Some(format!(
            "strconv.ParseInt: parsing \"{digits}\": value out of range"
        ))
    } else {
        None
    }
}

fn json_number_error(value: &JVal, depth: usize) -> Option<String> {
    match value {
        JVal::Number(number, Some(text))
            if !number.is_finite() && matches!(text.as_ref(), super::NumberText::YqFloat(_)) =>
        {
            scalar_json(text.text(), "!!float", depth, false).err()
        }
        JVal::Number(_, Some(text)) => hex_integer_error(text).map(|error| {
            format!(
                "{}{error}",
                "json: error calling MarshalJSON for type *yqlib.CandidateNode: ".repeat(depth + 1)
            )
        }),
        JVal::Array(items) => items
            .iter()
            .find_map(|item| json_number_error(item, depth + 1)),
        JVal::Object(items) => items
            .iter()
            .find_map(|(_, item)| json_number_error(item, depth + 1)),
        _ => None,
    }
}

// Reserve indentation allocations before the YAML renderer expands user widths.
fn charge_yaml_padding(
    value: &JVal,
    indent: usize,
    step: usize,
    remaining: &mut usize,
) -> Result<(), JqFault> {
    *remaining = remaining
        .checked_sub(indent)
        .ok_or(JqFault::Limit("maxMemoryBytes"))?;
    match value {
        JVal::Array(items) => {
            let child = indent
                .checked_add(2)
                .ok_or(JqFault::Limit("maxMemoryBytes"))?;
            for item in items {
                charge_yaml_padding(item, child, step, remaining)?;
            }
        }
        JVal::Object(items) => {
            let child = (indent / step + 1)
                .checked_mul(step)
                .ok_or(JqFault::Limit("maxMemoryBytes"))?;
            for (_, item) in items {
                charge_yaml_padding(item, child, step, remaining)?;
            }
        }
        _ => {}
    }
    Ok(())
}

pub(super) fn charge(value: &JVal, remaining: &mut usize) -> Result<(), JqFault> {
    let bytes = size_of::<Candidate>()
        + match value {
            JVal::Str(value) => value.len(),
            JVal::Number(_, Some(value)) => {
                size_of::<super::NumberText>()
                    + value.text().len()
                    + match value.as_ref() {
                        super::NumberText::YqHex { source, .. } | super::NumberText::YqOctal { source, .. } => source.len(),
                        _ => 0,
                    }
            }
            _ => 0,
        };
    *remaining = remaining
        .checked_sub(bytes)
        .ok_or(JqFault::Limit("maxMemoryBytes"))?;
    match value {
        JVal::Array(items) => {
            for item in items {
                charge(item, remaining)?;
            }
        }
        JVal::Object(items) => {
            for (key, value) in items {
                *remaining = remaining
                    .checked_sub(key.len())
                    .ok_or(JqFault::Limit("maxMemoryBytes"))?;
                charge(value, remaining)?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn collect(
    expression: &str,
    inputs: &[Candidate],
    vars: &JqScope<'_>,
    bindings: &BTreeMap<String, Candidate>,
) -> Result<(Vec<Candidate>, MatchingList), JqFault> {
    let mut output = Vec::new();
    let mut remaining = vars.max_value_bytes;
    let flow = evaluate(expression, inputs, vars, bindings, &mut |candidate| {
        charge(&candidate.value, &mut remaining)?;
        for key in &candidate.path {
            charge(key, &mut remaining)?;
        }
        remaining = remaining
            .checked_sub(candidate.scalar_text.as_ref().map_or(0, |text| text.len()))
            .ok_or(JqFault::Limit("maxMemoryBytes"))?;
        remaining = remaining
            .checked_sub(candidate.style.as_ref().map_or(0, |style| style.bytes))
            .ok_or(JqFault::Limit("maxMemoryBytes"))?;
        output.push(candidate);
        Ok(ControlFlow::Continue(()))
    })?;
    Ok((output, flow.continue_value().unwrap_or(MatchingList::Fresh)))
}

fn evaluate(
    expression: &str,
    inputs: &[Candidate],
    vars: &JqScope<'_>,
    bindings: &BTreeMap<String, Candidate>,
    emit: &mut Emit<'_>,
) -> Evaluation {
    vars.check_stack()?;
    vars.remaining_loop_iterations.set(
        vars.remaining_loop_iterations
            .get()
            .checked_sub(1)
            .ok_or(JqFault::Limit("maxSteps"))?,
    );
    let current: Vec<_> = inputs.iter().map(Candidate::current).collect();
    let inputs = current.as_slice();
    let expression = expression.trim();
    // Mike yq's comma has lower precedence than its pipeline operator.
    if let Some(branches) = split_jq_top(expression, ',') {
        let mut previous = MatchingList::Fresh;
        for (index, branch) in branches.iter().enumerate() {
            let (candidates, matching) = collect(branch, inputs, vars, bindings)?;
            // The first comma always creates a new list. Later commas must append
            // even when their RHS returns the original input or variable list.
            if index != 1 || matching == MatchingList::Fresh || matching != previous {
                for candidate in candidates {
                    if emit(candidate)?.is_break() {
                        return Ok(ControlFlow::Break(()));
                    }
                }
            }
            previous = matching;
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if let Some(stages) = split_jq_top(expression, '|') {
        let mut current = inputs.to_vec();
        let mut matching = MatchingList::Input;
        for (index, stage) in stages[..stages.len() - 1].iter().enumerate() {
            if let Some((source, target)) = super::split_jq_binary_right(stage, " as ")
                && let Some(name) = target.trim().strip_prefix('$')
                && !name.is_empty()
                && name.chars().all(|c| c == '_' || c.is_ascii_alphanumeric())
            {
                let body = stages[index + 1..].join(" | ");
                let together = current.iter().all(|candidate| candidate.root);
                let groups = if together {
                    vec![current.as_slice()]
                } else {
                    current.chunks(1).collect()
                };
                for group in groups {
                    for mut candidate in collect(&source, group, vars, bindings)?.0 {
                        candidate = candidate.current();
                        let detached = Candidate {
                            source: None,
                            ..candidate.clone()
                        };
                        aliases::retain_source(&detached, &mut candidate);
                        candidate.source = None;
                        candidate.parsed_children = false;
                        let mut scoped = bindings.clone();
                        let mut bound_vars = vars.clone();
                        bound_vars
                            .bindings
                            .insert(name.into(), (*candidate.value).clone());
                        scoped.insert(name.into(), candidate);
                        if evaluate(&body, group, &bound_vars, &scoped, emit)?.is_break() {
                            return Ok(ControlFlow::Break(()));
                        }
                    }
                }
                return Ok(ControlFlow::Continue(MatchingList::Fresh));
            }
            let (values, stage_matching) = collect(stage, &current, vars, bindings)?;
            current = values;
            if stage_matching != MatchingList::Input {
                matching = stage_matching;
            }
        }
        return evaluate(stages.last().unwrap(), &current, vars, bindings, emit).map(|flow| {
            flow.map_continue(|last| {
                if last == MatchingList::Input {
                    matching
                } else {
                    last
                }
            })
        });
    }
    if is_matching_outer_delim(expression, '(', ')') {
        return evaluate(
            &expression[1..expression.len() - 1],
            inputs,
            vars,
            bindings,
            emit,
        );
    }
    evaluate_operator(expression, inputs, vars, bindings, emit)
}

// Keep operator locals out of recursive pipeline/comma dispatch frames. In debug
// builds those locals otherwise exhaust the stack budget on ordinary filters.
fn evaluate_operator(
    expression: &str,
    inputs: &[Candidate],
    vars: &JqScope<'_>,
    bindings: &BTreeMap<String, Candidate>,
    emit: &mut Emit<'_>,
) -> Evaluation {
    vars.check_stack()?;
    if let Some((source, name, body)) = jq_parser::yq_reduce(expression)? {
        let parts = split_jq_top(body, ';')
            .filter(|parts| parts.len() == 2 && parts.iter().all(|part| !part.trim().is_empty()))
            .ok_or("bad expression, please check expression syntax")?;
        let items = collect(source, inputs, vars, bindings)?.0;
        let mut accumulator = collect(&parts[0], &inputs[..inputs.len().min(1)], vars, bindings)?.0;
        let mut scoped = bindings.clone();
        let mut bound_vars = vars.clone();
        for item in items {
            vars.budget
                .check_cancelled()
                .map_err(|error| JqFault::Halt(1, error))?;
            let mut item = item.current();
            let detached = Candidate {
                source: None,
                ..item.clone()
            };
            aliases::retain_source(&detached, &mut item);
            item.source = None;
            item.parsed_children = false;
            bound_vars.bindings.insert(name.into(), (*item.value).clone());
            scoped.insert(name.into(), item);
            accumulator = collect(&parts[1], &accumulator, &bound_vars, &scoped)?.0;
        }
        for candidate in accumulator {
            if emit(candidate)?.is_break() {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if let Some(call) = expression.strip_prefix("env").map(str::trim)
        && is_matching_outer_delim(call, '(', ')')
    {
        let argument = &call[1..call.len() - 1];
        let name = argument.trim().trim_matches('"').trim_matches('\'');
        let Some(text) = vars
            .env
            .get(name)
            .filter(|text| !text.is_empty() && crate::shell::is_exported_scalar(vars.env, name))
        else {
            return Err(format!("value for env variable '{name}' not provided in env()").into());
        };
        if text.len() > vars.max_value_bytes {
            return Err(JqFault::Limit("maxMemoryBytes"));
        }
        vars.remaining_loop_iterations.set(
            vars.remaining_loop_iterations
                .get()
                .checked_sub(text.len())
                .ok_or(JqFault::Limit("maxSteps"))?,
        );
        let source: Vec<_> = text.encode_utf16().collect();
        let document = config_mutations_rust::yaml::document::scan_yq_first(&source)
            .map_err(|error| JqFault::from(format!("yaml: {}", error.reason)))?;
        let text = String::from_utf16_lossy(&source[..document.end]);
        fn decode(
            id: usize,
            doc: &config_mutations_rust::yaml::document::Document,
            anchors: &mut BTreeMap<String, JVal>,
            style: &mut Rc<super::yq_style::Style>,
            remaining: &mut usize,
            vars: &JqScope<'_>,
        ) -> Result<JVal, JqFault> {
            use config_mutations_rust::{value::Value, yaml::document::Kind};
            vars.check_stack()?;
            let node = &doc.nodes[id];
            let text = String::from_utf16_lossy(&node.text);
            let value = match node.kind {
                Kind::Mapping => {
                    let mut entries = Vec::new();
                    for pair in node.children.as_chunks::<2>().0 {
                        let key = String::from_utf16_lossy(&doc.nodes[pair[0]].text);
                        let child = Rc::make_mut(style).children.entry(key.clone()).or_default();
                        entries.push((key, decode(pair[1], doc, anchors, child, remaining, vars)?));
                    }
                    JVal::Object(entries)
                }
                Kind::Sequence => JVal::Array(
                    node.children
                        .iter()
                        .enumerate()
                        .map(|(index, id)| {
                            let child = Rc::make_mut(style)
                                .children
                                .entry(index.to_string())
                                .or_default();
                            decode(*id, doc, anchors, child, remaining, vars)
                        })
                        .collect::<Result<_, _>>()?,
                ),
                Kind::Alias => anchors
                    .get(&text)
                    .cloned()
                    .ok_or_else(|| JqFault::from("unknown alias".to_owned()))?,
                Kind::Scalar => match &node.scalar {
                    Some(Value::Null) => JVal::Null,
                    Some(Value::Bool(value)) => JVal::Bool(*value),
                    Some(Value::Number(number)) => {
                        if text.parse::<i64>().is_ok() {
                            Rc::make_mut(style).typed = Some(("!!int", text.clone()));
                        }
                        let value = super::parse_yaml_scalar(&text, &mut BTreeMap::new());
                        if matches!(value, JVal::Number(_, _)) {
                            value
                        } else {
                            JVal::Number(*number, None)
                        }
                    }
                    _ if text.is_empty()
                        && !node.quoted
                        && node.block.is_none()
                        && node.tag.is_none() =>
                    {
                        JVal::Null
                    }
                    _ => JVal::Str(text),
                },
            };
            charge(&value, remaining)?;
            if let Some(anchor) = &node.anchor {
                anchors.insert(String::from_utf16_lossy(anchor), value.clone());
            }
            Ok(value)
        }
        let mut remaining = vars.max_value_bytes;
        let mut style = super::yq_style::parse(&text).unwrap_or_default();
        let value = decode(
            document.root,
            &document,
            &mut BTreeMap::new(),
            &mut style,
            &mut remaining,
            vars,
        )?;
        let presentation = Rc::make_mut(&mut style);
        for line in text.lines() {
            let trimmed = line.trim();
            if trimmed.starts_with('#') {
                presentation.document_header.push_str(trimmed);
                presentation.document_header.push('\n');
            } else if line.strip_prefix("---").is_some_and(|tail| tail.is_empty() || tail.starts_with([' ', '\t'])) {
                presentation.document_header.push_str("---\n");
            } else if !trimmed.is_empty() {
                break;
            }
        }
        let node = &document.nodes[document.root];
        presentation.empty_document = node.text.is_empty()
            && node.block.is_none()
            && node.tag.is_none()
            && node.kind == config_mutations_rust::yaml::document::Kind::Scalar
            && !node.quoted;
        if presentation.empty_document
            && presentation.document_header.is_empty()
            && !text.is_empty()
            && text.trim().is_empty()
        {
            presentation.document_header = format!("# {text}\n");
        }
        presentation.bytes = presentation
            .bytes
            .saturating_add(presentation.document_header.len());
        if presentation.bytes > remaining {
            return Err(JqFault::Limit("maxMemoryBytes"));
        }
        for input in inputs {
            if emit(Candidate {
                value: Rc::new(value.clone()),
                source: None,
                path: Vec::new(),
                parsed_children: true,
                style: Some(style.clone()),
                scalar_text: None,
                root: false,
                ..input.clone()
            })?
            .is_break()
            {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if expression == "." {
        for input in inputs {
            if emit(input.clone())?.is_break() {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Input));
    }
    if matches!(expression, "style" | "anchor" | "alias" | "head_comment") {
        for input in inputs {
            let text = if expression == "head_comment" {
                if input.root {
                    // The first document's leading comments belong to the root,
                    // not its first mapping key.
                    input.document
                        .and_then(|index| vars.yq?.docs.get(index))
                        .map_or_else(String::new, |document| document.head_comment.clone())
                } else {
                    input.style.as_ref().map_or_else(String::new, |style| {
                        style.head_comment.split('\n')
                            .map(|line| line.strip_prefix("# ").unwrap_or(line))
                            .collect::<Vec<_>>()
                            .join("\n")
                    })
                }
            } else {
                input.style.as_ref().map_or("", |style| match expression {
                    "anchor" => style.anchor.as_deref().unwrap_or(""),
                    "alias" => style.alias.as_ref().map_or("", |alias| alias.name.as_str()),
                    _ => style.name(),
                }).to_owned()
            };
            if emit(Candidate {
                source: None,
                value: Rc::new(JVal::Str(text)),
                path: input.replacement_path(),
                key_node: None,
                parsed_children: false,
                scalar_text: None,
                style: None,
                missing: false,
                root: false,
                ..input.clone()
            })?
            .is_break()
            {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if expression == "... style = \"\"" || expression == PRETTY_PRINT {
        for input in inputs {
            if let Some(style) = &input.style {
                // Candidates share source nodes, so repeated selections see this change.
                style.clear(&input.value, expression == PRETTY_PRINT);
            }
            if emit(input.clone())?.is_break() {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if is_matching_outer_delim(expression, '[', ']') {
        if inputs.is_empty() {
            return emit(Candidate {
                source: None,
                value: Rc::new(JVal::Array(Vec::new())),
                path: Vec::new(),
                key_node: None,
                key_parsed: false,
                key_quote: None,
                key: None,
                parsed_children: false,
                missing: false,
                document: None,
                root: false,
                origin: 0,
                scalar_text: None,
                style: None,
            })
            .map(|flow| flow.map_continue(|()| MatchingList::Fresh));
        }
        let body = expression[1..expression.len() - 1].trim();
        let together = inputs.iter().all(|candidate| candidate.root);
        let width = if together { inputs.len().max(1) } else { 1 };
        for group in inputs.chunks(width) {
            let mut items = Vec::new();
            let mut styles = BTreeMap::new();
            let mut remaining = vars.max_value_bytes;
            if !body.is_empty() {
                for input in group {
                    let _ = evaluate(
                        body,
                        std::slice::from_ref(input),
                        vars,
                        bindings,
                        &mut |mut candidate| {
                            aliases::retain_source(
                                &Candidate { source: None, ..candidate.clone() },
                                &mut candidate,
                            );
                            charge(&candidate.value, &mut remaining)?;
                            remaining = remaining
                                .checked_sub(
                                    candidate.scalar_text.as_ref().map_or(0, |text| text.len()),
                                )
                                .ok_or(JqFault::Limit("maxMemoryBytes"))?;
                            if let Some(style) = candidate.style {
                                remaining = remaining
                                    .checked_sub(style.bytes)
                                    .ok_or(JqFault::Limit("maxMemoryBytes"))?;
                                styles.insert(items.len().to_string(), style);
                            }
                            items.push(Rc::unwrap_or_clone(candidate.value));
                            Ok(ControlFlow::Continue(()))
                        },
                    )?;
                }
            }
            let candidate = Candidate {
                source: None,
                value: Rc::new(JVal::Array(items)),
                path: group[0].replacement_path(),
                key_node: None,
                key_parsed: group[0].key_parsed,
                key_quote: group[0].key_quote,
                key: group[0].key.clone(),
                parsed_children: false,
                missing: false,
                scalar_text: None,
                style: super::yq_style::Style::new(
                    None,
                    None,
                    None,
                    None,
                    false,
                    styles,
                    None,
                    None,
                    false,
                    None,
                    None,
                    None,
                    Vec::new(),
                    None,
                    None,
                    false,
                ),
                root: false,
                origin: if together { 0 } else { group[0].origin },
                ..group[0].clone()
            };
            if emit(candidate)?.is_break() {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if is_matching_outer_delim(expression, '{', '}') {
        let body = expression[1..expression.len() - 1].trim();
        let fields = if body.is_empty() {
            Vec::new()
        } else {
            split_jq_top(body, ',').unwrap_or_else(|| vec![body.to_owned()])
        };
        let empty = Candidate {
            source: None,
            value: Rc::new(JVal::Null),
            path: Vec::new(),
            key_node: None,
            key_parsed: false,
            key_quote: None,
            key: None,
            parsed_children: false,
            missing: false,
            document: None,
            root: false,
            origin: 0,
            scalar_text: None,
            style: None,
        };
        if fields.is_empty() {
            return emit(Candidate {
                source: None,
                value: Rc::new(JVal::Object(Vec::new())),
                scalar_text: Some(Rc::from("{}")),
                style: super::yq_style::Style::new(
                    None,
                    None,
                    None,
                    None,
                    false,
                    BTreeMap::new(),
                    None,
                    None,
                    false,
                    None,
                    None,
                    None,
                    Vec::new(),
                    Some(Rc::from("{}")),
                    None,
                    false,
                ),
                ..empty
            })
            .map(|flow| flow.map_continue(|()| MatchingList::Fresh));
        }
        for group in inputs.chunks(1).chain(inputs.is_empty().then_some(inputs)) {
            let input = group.first().unwrap_or(&empty);
            let initial = Candidate {
                source: None,
                value: Rc::new(JVal::Object(Vec::new())),
                style: None,
                scalar_text: None,
                path: Vec::new(),
                key_node: None,
                key_parsed: false,
                key_quote: None,
                key: None,
                parsed_children: false,
                missing: false,
                root: false,
                ..input.clone()
            };
            let mut states = vec![initial.clone()];
            for field in &fields {
                let (key, filter) = super::split_jq_binary(field, ":").map_or_else(
                    || (field.to_owned(), None),
                    |(key, value)| (key, Some(value)),
                );
                let key = key.trim();
                let keys = collect(key, group, vars, bindings)?.0;
                let Some(filter) = filter.as_deref() else {
                    if states.iter().any(|state| matches!(&*state.value, JVal::Object(entries) if !entries.is_empty())) {
                        return Err("CollectObject: mismatching node sizes; are you creating a map with mismatching key value pairs?".into());
                    }
                    states.clear();
                    break;
                };
                let mut next = Vec::new();
                let mut remaining = vars.max_value_bytes;
                if states.is_empty() {
                    states.push(initial.clone());
                }
                for state in states {
                    for key in &keys {
                        let name =
                            key.scalar_spelling()
                                .map(str::to_owned)
                                .unwrap_or_else(|| match &*key.value {
                                    JVal::Array(_) | JVal::Object(_) => String::new(),
                                    value => value.to_raw_string(true, false),
                                });
                        let index = JVal::Str(name.clone());
                        let values = collect(filter, group, vars, bindings)?.0;
                        for mut value in values {
                            // Constructed objects (including to_entries pairs) move values
                            // away from their source paths; aliases still target that source.
                            aliases::retain_source(&state, &mut value);
                            let mut updated =
                                state.assign(std::slice::from_ref(&index), &value, false)?;
                            let mut mapping_keys = state
                                .style
                                .as_ref()
                                .map_or_else(Vec::new, |style| style.keys.clone());
                            let metadata = super::yq_style::Key {
                                value_style: None,
                                value: (*key.value).clone(),
                                style: key.style.clone(),
                            };
                            if let JVal::Object(entries) = &*state.value
                                && let Some(position) =
                                    entries.iter().position(|(entry, _)| entry == &name)
                            {
                                mapping_keys[position] = metadata;
                            } else {
                                mapping_keys.push(metadata);
                            }
                            let children = updated
                                .style
                                .as_ref()
                                .map_or_else(BTreeMap::new, |style| style.children.clone());
                            updated.style = super::yq_style::Style::new(
                                None,
                                None,
                                None,
                                None,
                                false,
                                children,
                                None,
                                None,
                                false,
                                None,
                                None,
                                None,
                                mapping_keys,
                                None,
                                None,
                                false,
                            );
                            charge(&updated.value, &mut remaining)?;
                            remaining = remaining
                                .checked_sub(updated.style.as_ref().map_or(0, |style| style.bytes))
                                .ok_or(JqFault::Limit("maxMemoryBytes"))?;
                            next.push(updated);
                        }
                    }
                }
                states = next;
            }
            for state in states {
                if emit(state)?.is_break() {
                    return Ok(ControlFlow::Break(()));
                }
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if let Some(jq_parser::Binary::Pair(left, op, right)) = jq_parser::binary(expression, true)
        && matches!(op, "=" | "=c" | "|=" | "+=" | "-=" | "*=" | "%=")
    {
        if matches!(op, "=" | "|=")
            && let Some(selector) = jq_parser::yq_metadata_target(left, "tag")
        {
            if left.trim() == "tag" {
                return Err("'tag' expects 2 args but there is 1".into());
            }
            for input in inputs {
                let targets = collect(selector, std::slice::from_ref(input), vars, bindings)?.0;
                let values = if op == "=" {
                    Some(collect(right, std::slice::from_ref(input), vars, bindings)?.0)
                } else {
                    None
                };
                for target in targets {
                    let updates = match &values {
                        Some(values) => values.clone(),
                        None => collect(right, std::slice::from_ref(&target), vars, bindings)?.0,
                    };
                    for value in updates.into_iter().take(1) {
                        if value.missing {
                            continue;
                        }
                        let mut target = target.current();
                        target.set_tag(&value.value.to_raw_string(true, false));
                        target.commit(vars)?;
                    }
                }
                if emit(input.current())?.is_break() {
                    return Ok(ControlFlow::Break(()));
                }
            }
            return Ok(ControlFlow::Continue(MatchingList::Fresh));
        }
        if matches!(op, "=" | "|=")
            && let Some((metadata, selector)) = ["anchor", "head_comment", "line_comment"]
                .into_iter()
                .find_map(|name| {
                    jq_parser::yq_metadata_target(left, name).map(|selector| (name, selector))
                })
        {
            if left.trim() == metadata {
                return Err(format!("'{metadata}' expects 2 args but there is 1").into());
            }
            for input in inputs {
                let targets = collect(selector, std::slice::from_ref(input), vars, bindings)?.0;
                let values = if op == "=" {
                    Some(collect(right, std::slice::from_ref(input), vars, bindings)?.0)
                } else {
                    None
                };
                for target in targets {
                    let values = match &values {
                        Some(values) => values.clone(),
                        None => collect(right, std::slice::from_ref(&target), vars, bindings)?.0,
                    };
                    if let Some(value) = values.first() {
                        let mut name = value
                            .style
                            .as_ref()
                            .and_then(|style| style.alias.as_ref())
                            .map(|alias| alias.name.clone())
                            .or_else(|| value.scalar_spelling().map(str::to_owned))
                            .unwrap_or_else(|| {
                                if matches!(&*value.value, JVal::Array(_) | JVal::Object(_)) {
                                    String::new()
                                } else {
                                    value.value.to_raw_string(true, false)
                                }
                            });
                        if metadata != "anchor" {
                            // Stored comments include YAML markers. Bound the expanded
                            // spelling before allocating it, including multiline markers.
                            let bytes = name.len()
                                .saturating_add(name.lines().count().saturating_mul(3));
                            if bytes > vars.max_value_bytes {
                                return Err(JqFault::Limit("maxMemoryBytes"));
                            }
                            name = name.lines()
                                .map(|line| {
                                    if line.starts_with('#') { line.to_owned() }
                                    else { format!("# {line}") }
                                })
                                .collect::<Vec<_>>()
                                .join(if metadata == "line_comment" { "\n\n" } else { "\n" });
                        }
                        let mut target = target.current();
                        let style = target.style.get_or_insert_with(|| {
                            Rc::new(super::yq_style::Style {
                                bytes: size_of::<super::yq_style::Style>(),
                                ..Default::default()
                            })
                        });
                        let style = Rc::make_mut(style);
                        let previous = match metadata {
                            "head_comment" => style.head_comment.len(),
                            "line_comment" => style.line_comment.as_ref().map_or(0, String::len),
                            _ => style.anchor.as_ref().map_or(0, String::len),
                        };
                        style.bytes = style.bytes.saturating_sub(previous).saturating_add(name.len());
                        match metadata {
                            "head_comment" => style.head_comment = name,
                            "line_comment" => style.line_comment = (!name.is_empty()).then_some(name),
                            _ => style.anchor = (!name.is_empty()).then_some(name),
                        }
                        target.commit(vars)?;
                    }
                }
                if emit(input.current())?.is_break() {
                    return Ok(ControlFlow::Break(()));
                }
            }
            return Ok(ControlFlow::Continue(MatchingList::Fresh));
        }
        if let Some(selector) = left.trim().strip_suffix(" style") {
            for input in inputs {
                let (targets, _) =
                    collect(selector.trim(), std::slice::from_ref(input), vars, bindings)?;
                for target in targets {
                    let (values, _) = collect(
                        right,
                        std::slice::from_ref(if op == "|=" { &target } else { input }),
                        vars,
                        bindings,
                    )?;
                    for value in values {
                        let name = value.value.to_raw_string(true, false);
                        let mut updated = target.current();
                        updated.style = Some(Rc::new(super::yq_style::Style::with_name(
                            updated.style.as_deref(),
                            &updated.value,
                            &name,
                        )?));
                        updated.commit(vars)?;
                    }
                }
                if emit(input.current())?.is_break() {
                    return Ok(ControlFlow::Break(()));
                }
            }
            return Ok(ControlFlow::Continue(MatchingList::Fresh));
        }
        for input in inputs {
            let yq = vars.yq.unwrap();
            yq.next
                .set(input.document.map_or(yq.docs.len() + 1, |index| index + 1));
            let style_target = matches!(op, "=" | "=c" | "|=")
                .then(|| jq_parser::yq_metadata_target(left, "style"))
                .flatten();
            let mut targets = collect(
                style_target.unwrap_or(left),
                std::slice::from_ref(input),
                vars,
                bindings,
            )?.0;
            // Native update assignment visits selections in reverse: children
            // must finish before replacing a parent detaches their source nodes.
            if op == "|=" && style_target.is_none() {
                targets.reverse();
            }
            // Plain assignment evaluates its RHS before changing any target.
            let values = if matches!(op, "=" | "=c") {
                Some(collect(right, std::slice::from_ref(input), vars, bindings)?.0)
            } else {
                None
            };
            let mut updated = input.current();
            for selected in targets {
                let selected = selected.assignment_target(vars)?;
                let old = selected.current();
                let replacements = if let Some(values) = &values {
                    values.clone()
                } else if op == "|=" {
                    let mut first = Vec::new();
                    let _ = evaluate(
                        right,
                        std::slice::from_ref(&old),
                        vars,
                        bindings,
                        &mut |candidate| {
                            first.push(candidate);
                            Ok(ControlFlow::Break(()))
                        },
                    )?;
                    first
                } else {
                    collect(right, std::slice::from_ref(input), vars, bindings)?.0
                };
                let mut matched = false;
                for rhs in &replacements {
                    let rhs = rhs.current();
                    if op == "+=" && rhs.missing {
                        continue;
                    }
                    vars.remaining_loop_iterations.set(
                        vars.remaining_loop_iterations
                            .get()
                            .checked_sub(1)
                            .ok_or(JqFault::Limit("maxSteps"))?,
                    );
                    let replacement = if matches!(op, "=" | "=c" | "|=") {
                        rhs
                    } else if op == "+="
                        && let Some(result) = alias_addition(&old, &rhs, vars.max_value_bytes)?
                    {
                        result
                    } else if let Some(result) = timestamp_arithmetic::arithmetic(
                        &old, &rhs, &op[..1], vars.max_value_bytes,
                    )? {
                        result
                    } else if op == "*="
                        && let Some(result) = old.multiply_alias(&rhs, vars.max_value_bytes)?
                    {
                        result
                    } else {
                        // Compound RHS results all use the original target value.
                        let value = arithmetic(
                            old.arithmetic_value()?.as_ref(),
                            rhs.arithmetic_value()?.as_ref(),
                            &op[..1],
                            vars.max_value_bytes,
                            (&old.nice_path(), &rhs.nice_path()),
                            (old.scalar_spelling(), rhs.scalar_spelling()),
                        )?;
                        let style = arithmetic_style(&old, &rhs, &op[..1], &value)?;
                        Candidate {
                            source: None,
                            value: Rc::new(value),
                            style,
                            scalar_text: None,
                            ..old.clone()
                        }
                    };
                    let target = selected.current();
                    let assigned = target.replace(
                        replacement,
                        matches!(op, "=" | "=c" | "|=")
                            || target.style.as_ref().is_some_and(|style| style.custom_tag.is_some()),
                        op == "=c", vars,
                    )?;
                    if let Some(source) = updated.source_root()
                        && assigned.source_root().is_some_and(|target| !Rc::ptr_eq(&source, &target))
                    {
                        // Editing a retained alias source also changes its expanded
                        // values in the document that contains the copied alias.
                        aliases::refresh_sources(&source, vars)?;
                    }
                    // Slice candidates are detached; only source-backed assignments
                    // propagate through commit to the input document.
                    updated = updated.current();
                    let mut remaining = vars.max_value_bytes;
                    charge(&updated.value, &mut remaining)?;
                    if updated
                        .style
                        .as_ref()
                        .is_some_and(|style| style.bytes > remaining)
                    {
                        return Err(JqFault::Limit("maxMemoryBytes"));
                    }
                    matched = true;
                }
                if !matched {
                    old.commit(vars)?;
                    updated = updated.current();
                }
            }
            updated.root = input.root && super::yq_references::keeps_root(expression);
            if emit(updated)?.is_break() {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if let Some((left, op, right)) = match jq_parser::binary(expression, true) {
        Some(jq_parser::Binary::Pair(left, op, right)) => Some((left, op, right)),
        Some(jq_parser::Binary::LiteralChain { left, suffix })
            if inputs.len() > 1 && inputs.iter().all(|candidate| candidate.root) =>
        {
            // Each literal yields once per root. Keep yq's right-associative
            // cross products instead of folding the single-byte arithmetic ops.
            let end = if let Some(flags) = suffix.strip_prefix('*') {
                1 + flags.bytes().take_while(|b| matches!(b, b'+' | b'd' | b'?' | b'n')).count()
            } else { 1 };
            Some((left, &suffix[..end], &suffix[end..]))
        }
        _ => None,
    } && (op.starts_with('*') || matches!(
        op,
        "+" | "-" | "/" | "%" | "==" | "!=" | "<" | "<=" | ">" | ">=" | "and" | "or" | "//"
    )) {
        let width = if inputs.iter().all(|candidate| candidate.root) {
            inputs.len().max(1)
        } else {
            1
        };
        let mut alternatives = Vec::new();
        let mut remaining_alternatives = vars.max_value_bytes;
        for group in inputs
            .chunks(width)
            .chain(inputs.is_empty().then_some(inputs))
        {
            let mut left = collect(left, group, vars, bindings)?.0;
            if op == "+" {
                left.retain(|candidate| !candidate.missing);
            }
            if group.is_empty() && left.is_empty() {
                continue;
            }
            if op == "//" {
                for candidate in left.iter().map(Some).chain(left.is_empty().then_some(None)) {
                    vars.remaining_loop_iterations.set(
                        vars.remaining_loop_iterations
                            .get()
                            .checked_sub(1)
                            .ok_or(JqFault::Limit("maxSteps"))?,
                    );
                    let mut values = if candidate.is_some_and(Candidate::truthy) {
                        vec![candidate.unwrap().clone()]
                    } else {
                        collect(right, group, vars, bindings)?.0
                    };
                    // RHS lookup may have promoted the shared null LHS to a map.
                    if let Some(candidate) = candidate {
                        let candidate = candidate.current();
                        if candidate.truthy() || values.is_empty() {
                            values = vec![candidate];
                        }
                    }
                    for value in values {
                        charge(&value.value, &mut remaining_alternatives)?;
                        for key in &value.path {
                            charge(key, &mut remaining_alternatives)?;
                        }
                        for bytes in [
                            value.scalar_text.as_ref().map_or(0, |text| text.len()),
                            value.style.as_ref().map_or(0, |style| style.bytes),
                        ] {
                            remaining_alternatives = remaining_alternatives
                                .checked_sub(bytes)
                                .ok_or(JqFault::Limit("maxMemoryBytes"))?;
                        }
                        alternatives.push(value);
                    }
                }
                continue;
            }
            if matches!(op, "and" | "or") {
                let mut emit_bool = |value| {
                    vars.remaining_loop_iterations.set(
                        vars.remaining_loop_iterations
                            .get()
                            .checked_sub(1)
                            .ok_or(JqFault::Limit("maxSteps"))?,
                    );
                    emit(Candidate {
                        source: None,
                        value: Rc::new(JVal::Bool(value)),
                        path: Vec::new(),
                        key_node: None,
                        key_parsed: false,
                        key_quote: None,
                        key: None,
                        parsed_children: false,
                        missing: false,
                        document: None,
                        origin: 0,
                        scalar_text: None,
                        style: None,
                        root: false,
                    })
                };
                for first in left.iter().map(Some).chain(left.is_empty().then_some(None)) {
                    let truthy = first.is_some_and(Candidate::truthy);
                    if if op == "and" { !truthy } else { truthy } {
                        if emit_bool(truthy)?.is_break() {
                            return Ok(ControlFlow::Break(()));
                        }
                        continue;
                    }
                    let right = collect(right, group, vars, bindings)?.0;
                    if right.is_empty() && emit_bool(false)?.is_break() {
                        return Ok(ControlFlow::Break(()));
                    }
                    for second in right {
                        if emit_bool(second.truthy())?.is_break() {
                            return Ok(ControlFlow::Break(()));
                        }
                    }
                }
                continue;
            }
            let mut right = collect(right, group, vars, bindings)?.0;
            if op == "+" {
                right.retain(|candidate| !candidate.missing);
            }
            if !group.is_empty() && op == "+" && (left.is_empty() || right.is_empty()) {
                for candidate in left.into_iter().chain(right) {
                    if emit(candidate)?.is_break() {
                        return Ok(ControlFlow::Break(()));
                    }
                }
                continue;
            }
            if matches!(op, "==" | "!=" | "<" | "<=" | ">" | ">=")
                && (left.is_empty() || right.is_empty())
            {
                let both_empty = left.is_empty() && right.is_empty();
                let candidates = if !left.is_empty() {
                    &left[..]
                } else if !right.is_empty() {
                    &right[..]
                } else {
                    &group[..1]
                };
                for candidate in candidates {
                    let equal = both_empty
                        || (candidate
                            .style
                            .as_ref()
                            .is_none_or(|style| style.alias.is_none())
                            && matches!(&*candidate.value, JVal::Null));
                    let value = match op {
                        "==" => equal,
                        "!=" => !equal,
                        _ => both_empty && matches!(op, "<=" | ">="),
                    };
                    let path = if both_empty {
                        Vec::new()
                    } else {
                        candidate.replacement_path()
                    };
                    let reset_metadata = path.is_empty();
                    if emit(Candidate {
                        source: None,
                        value: Rc::new(JVal::Bool(value)),
                        path,
                        key_node: None,
                        key_parsed: candidate.key_parsed,
                        key_quote: candidate.key_quote,
                        key: candidate.key.clone(),
                        parsed_children: false,
                        missing: false,
                        root: false,
                        document: if reset_metadata {
                            None
                        } else {
                            candidate.document
                        },
                        origin: if reset_metadata { 0 } else { candidate.origin },
                        scalar_text: None,
                        style: None,
                    })?
                    .is_break()
                    {
                        return Ok(ControlFlow::Break(()));
                    }
                }
                continue;
            }
            for first in &left {
                for second in &right {
                    vars.remaining_loop_iterations.set(
                        vars.remaining_loop_iterations
                            .get()
                            .checked_sub(1)
                            .ok_or(JqFault::Limit("maxSteps"))?,
                    );
                    if op == "+"
                        && let Some(result) = alias_addition(first, second, vars.max_value_bytes)?
                    {
                        if emit(result)?.is_break() {
                            return Ok(ControlFlow::Break(()));
                        }
                        continue;
                    }
                    if let Some(result) = timestamp_arithmetic::arithmetic(
                        first, second, op, vars.max_value_bytes,
                    )? {
                        if emit(result)?.is_break() {
                            return Ok(ControlFlow::Break(()));
                        }
                        continue;
                    }
                    if op.starts_with('*') {
                        if emit(merge::multiply(first, second, op, vars)?)?.is_break() {
                            return Ok(ControlFlow::Break(()));
                        }
                        continue;
                    }
                    let (l, r) = (&*first.value, &*second.value);
                    let value = match op {
                        "==" | "!=" => {
                            let aliases = first
                                .style
                                .as_ref()
                                .is_some_and(|style| style.alias.is_some())
                                || second
                                    .style
                                    .as_ref()
                                    .is_some_and(|style| style.alias.is_some());
                            let is_null = |candidate: &Candidate| {
                                candidate
                                    .style
                                    .as_ref()
                                    .is_some_and(|style| style.null.is_some())
                                    || matches!(&*candidate.value, JVal::Null)
                                        && candidate
                                            .style
                                            .as_ref()
                                            .is_none_or(|style| style.custom_tag.is_none())
                            };
                            let equal = !aliases
                                && match (l, r) {
                                    (JVal::Array(_) | JVal::Object(_), _)
                                    | (_, JVal::Array(_) | JVal::Object(_)) => false,
                                    _ if is_null(first) => is_null(second),
                                    _ => super::yq_glob_match(
                                        &first.scalar_spelling().map_or_else(
                                            || l.to_raw_string(true, false),
                                            str::to_owned,
                                        ),
                                        &second.scalar_spelling().map_or_else(
                                            || r.to_raw_string(true, false),
                                            str::to_owned,
                                        ),
                                    ),
                                };
                            JVal::Bool(equal == (op == "=="))
                        }
                        "<" | "<=" | ">" | ">=" => {
                            JVal::Bool(comparison::compare(first, second, op, vars)?)
                        }
                        _ => arithmetic(
                            first.arithmetic_value()?.as_ref(),
                            second.arithmetic_value()?.as_ref(),
                            op,
                            vars.max_value_bytes,
                            (&first.nice_path(), &second.nice_path()),
                            (first.scalar_spelling(), second.scalar_spelling()),
                        )?,
                    };
                    let comparison = matches!(op, "==" | "!=" | "<" | "<=" | ">" | ">=");
                    let null_addition = op == "+" && matches!(l, JVal::Null);
                    let style = if comparison {
                        None
                    } else {
                        arithmetic_style(first, second, op, &value)?
                    };
                    let mut path = if comparison {
                        first.replacement_path()
                    } else {
                        first.path.clone()
                    };
                    // A null key becomes a value at its original scalar path,
                    // without the tag or quotes used in the internal mapping key.
                    if null_addition && first.key_node == Some(true)
                        && let Some(text) = first.scalar_spelling()
                        && let Some(key) = path.last_mut()
                    {
                        *key = JVal::Str(text.to_owned());
                    }
                    let reset_metadata = comparison && path.is_empty();
                    if emit(Candidate {
                        parsed_children: !matches!(value, JVal::Array(_) | JVal::Object(_))
                            && first.parsed_children,
                        source: None,
                        value: Rc::new(value),
                        path,
                        key_node: if comparison || null_addition {
                            None
                        } else {
                            first.key_node
                        },
                        missing: false,
                        style,
                        scalar_text: None,
                        root: false,
                        document: if reset_metadata { None } else { first.document },
                        origin: if reset_metadata { 0 } else { first.origin },
                        ..first.clone()
                    })?
                    .is_break()
                    {
                        return Ok(ControlFlow::Break(()));
                    }
                }
            }
        }
        for candidate in alternatives {
            if emit(candidate)?.is_break() {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if expression.starts_with('"') && expression.ends_with('"') && expression.contains("\\(") {
        for group in inputs.chunks(1).chain(inputs.is_empty().then_some(&[][..])) {
            let input = group.first();
            let strings =
                super::interpolate_string(&expression[1..expression.len() - 1], |expr| {
                    let candidates = collect(expr, group, vars, bindings)?.0;
                    let text = if let Some(candidate) = candidates.first() {
                        if let Some(alias) = candidate
                            .style
                            .as_ref()
                            .and_then(|style| style.alias.as_ref())
                        {
                            format!("*{}", alias.name)
                        } else if matches!(&*candidate.value, JVal::Array(_) | JVal::Object(_)) {
                            let yq = vars.yq.unwrap();
                            let mut remaining = vars.max_value_bytes;
                            charge(&candidate.value, &mut remaining)?;
                            charge_yaml_padding(
                                &candidate.value,
                                0,
                                yq.yaml_indent,
                                &mut remaining,
                            )?;
                            super::jval_to_yaml(
                                &candidate.value,
                                0,
                                yq.yaml_indent,
                                &BTreeMap::new(),
                                "",
                                candidate.style.as_deref(),
                                false,
                                false,
                                0,
                            )
                            .trim_end_matches('\n')
                            .to_owned()
                        } else {
                            candidate
                                .scalar_spelling()
                                .map(str::to_owned)
                                .unwrap_or_else(|| candidate.value.to_raw_string(true, false))
                        }
                    } else {
                        String::new()
                    };
                    Ok(vec![text])
                })?;
            for text in strings {
                let value = JVal::Str(text);
                let mut remaining = vars.max_value_bytes;
                charge(&value, &mut remaining)?;
                if emit(Candidate {
                    source: None,
                    value: Rc::new(value),
                    path: input.map_or_else(Vec::new, Candidate::replacement_path),
                    key_node: None,
                    key_parsed: input.is_some_and(|input| input.key_parsed),
                    key_quote: input.and_then(|input| input.key_quote),
                    key: input.and_then(|input| input.key.clone()),
                    document: input.and_then(|input| input.document),
                    origin: input.map_or(0, |input| input.origin),
                    parsed_children: false,
                    style: None,
                    scalar_text: None,
                    missing: false,
                    root: false,
                })?
                .is_break()
                {
                    return Ok(ControlFlow::Break(()));
                }
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if let Some(value) =
        number(expression).or_else(|| super::parse_single_json_strict(expression).ok())
        && !matches!(value, JVal::Array(_) | JVal::Object(_))
    {
        let scalar_text = matches!(value, JVal::Number(_, _)).then(|| Rc::from(expression));
        let style = super::yq_style::Style::new(
            None,
            None,
            None,
            None,
            false,
            BTreeMap::new(),
            None,
            None,
            false,
            None,
            None,
            None,
            Vec::new(),
            scalar_text.clone(),
            None,
            false,
        );
        for _ in 0..inputs.len().max(1) {
            if emit(Candidate {
                source: None,
                value: Rc::new(value.clone()),
                path: Vec::new(),
                key_node: None,
                key_parsed: false,
                key_quote: None,
                key: None,
                parsed_children: false,
                missing: false,
                document: None,
                root: false,
                origin: 0,
                scalar_text: scalar_text.clone(),
                style: style.clone(),
            })?
            .is_break()
            {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    let (name, argument) = expression
        .find('(')
        .filter(|&pos| is_matching_outer_delim(&expression[pos..], '(', ')'))
        .map_or((expression, None), |pos| {
            (
                expression[..pos].trim(),
                Some(expression[pos + 1..expression.len() - 1].trim()),
            )
        });
    if matches!(name, "trim" | "upcase" | "downcase") && argument.is_none() {
        for input in inputs {
            let input = input.current();
            let alias = input.style.as_ref().and_then(|style| style.alias.as_ref());
            let tag = if alias.is_some() {
                ""
            } else {
                input
                    .style
                    .as_ref()
                    .and_then(|style| {
                        style
                            .custom_tag
                            .as_deref()
                            .or_else(|| style.typed.as_ref().map(|(tag, _)| *tag))
                    })
                    .unwrap_or_else(|| super::yq_tag(&input.value))
            };
            let text = alias
                .map(|alias| alias.name.as_str())
                .or_else(|| input.scalar_spelling())
                .or_else(|| match &*input.value {
                    JVal::Str(text) => Some(text.as_str()),
                    _ => None,
                })
                .unwrap_or("");
            vars.remaining_loop_iterations.set(
                vars.remaining_loop_iterations
                    .get()
                    .checked_sub(text.len().max(1))
                    .ok_or(JqFault::Limit("maxSteps"))?,
            );
            if input.guessed_tag(text, tag) != "!!str" {
                let verb = if name == "trim" {
                    "trim"
                } else {
                    "change case with"
                };
                return Err(format!("cannot {verb} {tag}, can only operate on strings. ").into());
            }
            let value = JVal::Str(if name == "trim" {
                text.trim().to_owned()
            } else {
                super::yq_case::convert(text, name == "upcase")
            });
            let style = input
                .style
                .as_ref()
                .filter(|style| style.alias.is_none())
                .and_then(|style| style.updated(&input.value, &value));
            if emit(Candidate {
                source: None,
                value: Rc::new(value),
                path: input.replacement_path(),
                key_node: None,
                parsed_children: false,
                style,
                scalar_text: None,
                missing: false,
                root: false,
                ..input.clone()
            })?
            .is_break()
            {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if matches!(name, "match" | "capture" | "test" | "sub")
        && let Some(argument) = argument
    {
        let mut arguments = |expression: &str| {
            Ok(collect(expression, inputs, vars, bindings)?
                .0
                .into_iter()
                .map(|candidate| {
                    candidate
                        .style
                        .as_ref()
                        .and_then(|style| style.alias.as_ref().map(|alias| alias.name.as_str()))
                        .or_else(|| candidate.scalar_spelling())
                        .map(str::to_owned)
                        .unwrap_or_else(|| match &*candidate.value {
                            JVal::Array(_) | JVal::Object(_) => String::new(),
                            value => value.to_raw_string(true, false),
                        })
                })
                .collect())
        };
        let (pattern, option) = if name == "sub" {
            super::yq_sub::arguments(argument, &mut arguments)?
        } else {
            super::yq_regex::arguments(argument, vars, &mut arguments)?
        };
        vars.remaining_loop_iterations.set(
            vars.remaining_loop_iterations
                .get()
                .checked_sub(pattern.len().max(1))
                .ok_or(JqFault::Limit("maxSteps"))?,
        );
        if pattern.len().saturating_mul(32) > vars.max_value_bytes {
            return Err(JqFault::Limit("maxMemoryBytes"));
        }
        let rx = super::ZeroRegex::yq(&pattern)?;
        for input in inputs {
            let input = input.current();
            let alias = input.style.as_ref().and_then(|style| style.alias.as_ref());
            let tag = if alias.is_some() { "" } else {
                input.style.as_ref().and_then(|style| style.custom_tag.as_deref()
                    .or_else(|| style.typed.as_ref().map(|(tag, _)| *tag)))
                    .unwrap_or_else(|| super::yq_tag(&input.value))
            };
            let text = alias.map(|alias| alias.name.as_str())
                .or_else(|| input.scalar_spelling())
                .or_else(|| match &*input.value { JVal::Str(text) => Some(text.as_str()), _ => None })
                .unwrap_or("");
            vars.remaining_loop_iterations.set(
                vars.remaining_loop_iterations.get().checked_sub(text.len().max(1))
                    .ok_or(JqFault::Limit("maxSteps"))?,
            );
            if input.guessed_tag(text, tag) != "!!str" {
                let verb = if name == "sub" { "substitute" } else { "match" };
                return Err(format!("cannot {verb} with {tag}, can only {verb} strings. Hint: Most often you'll want to use '|=' over '=' for this operation").into());
            }
            let mut output = |value: JVal| {
                let style = if name == "sub" {
                    input
                        .style
                        .as_ref()
                        .filter(|style| style.alias.is_none())
                        .and_then(|style| style.updated(&input.value, &value))
                } else {
                    None
                };
                emit(Candidate {
                    source: None,
                    value: Rc::new(value),
                    path: input.replacement_path(),
                    key_node: None,
                    parsed_children: false,
                    style,
                    scalar_text: None,
                    missing: false,
                    root: false,
                    ..input.clone()
                })
            };
            let flow = if name == "sub" {
                output(JVal::Str(super::yq_sub::replace(
                    text, &pattern, &rx, &option, vars,
                )?))?
            } else {
                super::yq_regex::extract(
                    name,
                    &pattern,
                    &rx,
                    &option,
                    text,
                    vars,
                    &mut output,
                )?
            };
            if flow.is_break() {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if matches!(name, "split" | "join") && let Some(argument) = argument {
        let spelling = |candidate: &Candidate| {
            candidate.style.as_ref()
                .and_then(|style| style.alias.as_ref().map(|alias| alias.name.as_str()))
                .or_else(|| candidate.scalar_spelling())
                .map(str::to_owned)
                .unwrap_or_else(|| match &*candidate.value {
                    JVal::Array(_) | JVal::Object(_) => String::new(),
                    value => value.to_raw_string(true, false),
                })
        };
        let arguments = collect(argument, inputs, vars, bindings)?.0;
        let separator = arguments.first().map(spelling).unwrap_or_default();
        vars.remaining_loop_iterations.set(
            vars.remaining_loop_iterations.get().checked_sub(separator.len())
                .ok_or(JqFault::Limit("maxSteps"))?,
        );
        for input in inputs {
            vars.remaining_loop_iterations.set(
                vars.remaining_loop_iterations.get().checked_sub(1)
                    .ok_or(JqFault::Limit("maxSteps"))?,
            );
            let input = input.current();
            let alias = input.style.as_ref().is_some_and(|style| style.alias.is_some());
            let tag = if alias { "" } else {
                input.style.as_ref().and_then(|style| style.custom_tag.as_deref()
                    .or_else(|| style.typed.as_ref().map(|(tag, _)| *tag)))
                    .unwrap_or_else(|| super::yq_tag(&input.value))
            };
            let value = if name == "join" {
                let JVal::Array(items) = &*input.value else {
                    return Err(format!("cannot join with {tag}, can only join arrays of scalars").into());
                };
                if alias {
                    return Err("cannot join with , can only join arrays of scalars".into());
                }
                let mut text = String::new();
                for (index, item) in items.iter().enumerate() {
                    let member = input.selected(item.clone(), &index.to_string(), None);
                    let member_alias = member.style.as_ref().is_some_and(|style| style.alias.is_some());
                    let part = if !member_alias && matches!(item, JVal::Null)
                        && member.style.as_ref().is_none_or(|style| style.custom_tag.is_none()) {
                        String::new()
                    } else { spelling(&member) };
                    let width = part.len().saturating_add(if index == 0 { 0 } else { separator.len() });
                    vars.remaining_loop_iterations.set(
                        vars.remaining_loop_iterations.get().checked_sub(width.saturating_add(1))
                            .ok_or(JqFault::Limit("maxSteps"))?,
                    );
                    if text.len().saturating_add(width) > vars.max_value_bytes {
                        return Err(JqFault::Limit("maxValueBytes"));
                    }
                    if index > 0 { text.push_str(&separator); }
                    text.push_str(&part);
                }
                JVal::Str(text)
            } else {
                if tag == "!!null" { continue; }
                let text = spelling(&input);
                vars.remaining_loop_iterations.set(
                    vars.remaining_loop_iterations.get().checked_sub(text.len())
                        .ok_or(JqFault::Limit("maxSteps"))?,
                );
                let string = input.guessed_tag(&text, tag) == "!!str";
                if !string {
                    return Err(format!("cannot split {tag}, can only split strings").into());
                }
                super::split_jq_string(&text, &separator, vars.max_value_bytes)?
            };
            let mut remaining = vars.max_value_bytes;
            charge(&value, &mut remaining)?;
            if emit(Candidate {
                source: None, value: Rc::new(value), path: input.replacement_path(),
                key_node: None, parsed_children: false, style: None, scalar_text: None,
                missing: false, root: false, ..input
            })?.is_break() {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if name == "format_datetime" {
        let argument = argument.filter(|argument| !argument.is_empty())
            .ok_or("'format_datetime' expects 1 arg but received none")?;
        let arguments = collect(argument, inputs, vars, bindings)?.0;
        let layout = arguments.first().ok_or("could not find format for format_time")?;
        for input in inputs {
            if emit(format_datetime::apply(input, layout, vars)?)?.is_break() {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if name == "contains" {
        let argument = argument.filter(|argument| !argument.is_empty())
            .ok_or("'contains' expects 1 arg but received none")?;
        for input in inputs {
            for argument in collect(argument, std::slice::from_ref(input), vars, bindings)?.0 {
                let result = contains::contains(input, &argument, vars)?;
                if emit(Candidate {
                    source: None,
                    value: Rc::new(JVal::Bool(result)),
                    path: input.replacement_path(),
                    key_node: None,
                    parsed_children: false,
                    style: None,
                    scalar_text: None,
                    missing: false,
                    root: false,
                    ..input.clone()
                })?.is_break() {
                    return Ok(ControlFlow::Break(()));
                }
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if name == "has" {
        let argument = argument
            .filter(|argument| !argument.is_empty())
            .ok_or("'has' expects 1 arg but received none")?;
        let spelling = |candidate: &Candidate| {
            candidate
                .style
                .as_ref()
                .and_then(|style| style.alias.as_ref().map(|alias| alias.name.as_str()))
                .or_else(|| candidate.scalar_spelling())
                .map(str::to_owned)
                .unwrap_or_else(|| match &*candidate.value {
                    JVal::Array(_) | JVal::Object(_) => String::new(),
                    value => value.to_raw_string(true, false),
                })
        };
        let arguments = collect(argument, inputs, vars, bindings)?.0;
        let key = arguments.first();
        let requested = key.map(spelling).unwrap_or_default();
        vars.remaining_loop_iterations.set(
            vars.remaining_loop_iterations
                .get()
                .checked_sub(requested.len())
                .ok_or(JqFault::Limit("maxSteps"))?,
        );
        for input in inputs {
            vars.remaining_loop_iterations.set(
                vars.remaining_loop_iterations
                    .get()
                    .checked_sub(1)
                    .ok_or(JqFault::Limit("maxSteps"))?,
            );
            let input = input.current();
            let mut result = false;
            if input
                .style
                .as_ref()
                .is_none_or(|style| style.alias.is_none())
            {
                match &*input.value {
                    JVal::Object(entries) => {
                        for (index, (name, _)) in entries.iter().enumerate() {
                            let text = input
                                .style
                                .as_ref()
                                .and_then(|style| style.keys.get(index))
                                .map_or_else(
                                    || name.clone(),
                                    |key| {
                                        spelling(&Candidate {
                                            value: Rc::new(key.value.clone()),
                                            style: key.style.clone(),
                                            scalar_text: None,
                                            source: None,
                                            ..input.clone()
                                        })
                                    },
                                );
                            vars.remaining_loop_iterations.set(
                                vars.remaining_loop_iterations
                                    .get()
                                    .checked_sub(1 + text.len())
                                    .ok_or(JqFault::Limit("maxSteps"))?,
                            );
                            if text == requested {
                                result = true;
                                break;
                            }
                        }
                    }
                    JVal::Array(items) => {
                        if let Some(key) = key
                            && key.style.as_ref().is_none_or(|style| style.alias.is_none())
                            && key
                                .style
                                .as_ref()
                                .and_then(|style| {
                                    style
                                        .custom_tag
                                        .as_deref()
                                        .or_else(|| style.typed.as_ref().map(|(tag, _)| *tag))
                                })
                                .unwrap_or_else(|| super::yq_tag(&key.value))
                                == "!!int"
                        {
                            let index = requested.parse::<i64>().map_err(|error| {
                                let reason = if matches!(
                                    error.kind(),
                                    std::num::IntErrorKind::PosOverflow
                                        | std::num::IntErrorKind::NegOverflow
                                ) {
                                    "value out of range"
                                } else {
                                    "invalid syntax"
                                };
                                format!(
                                    "strconv.ParseInt: parsing {}: {reason}",
                                    JVal::Str(requested.clone()).to_json_string(true, false, 0)
                                )
                            })?;
                            result = index >= 0 && (index as u64) < items.len() as u64;
                        }
                    }
                    _ => {}
                }
            }
            if emit(Candidate {
                source: None,
                value: Rc::new(JVal::Bool(result)),
                path: input.replacement_path(),
                key_node: None,
                parsed_children: false,
                style: None,
                scalar_text: None,
                missing: false,
                root: false,
                ..input.clone()
            })?
            .is_break()
            {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if name == "omit" {
        let argument = argument.filter(|argument| !argument.is_empty())
            .ok_or("'omit' expects 1 arg but received none")?;
        let arguments = collect(argument, inputs, vars, bindings)?.0;
        return omit::evaluate(inputs, arguments.first(), vars, emit);
    }
    if name == "pick" {
        let argument = argument.filter(|argument| !argument.is_empty())
            .ok_or("'pick' expects 1 arg but received none")?;
        for input in inputs {
            let input = input.current();
            for keys in collect(argument, std::slice::from_ref(&input), vars, bindings)?.0 {
                if emit(pick::pick(&input, &keys, vars)?)?.is_break() {
                    return Ok(ControlFlow::Break(()));
                }
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if name == "sort_keys" {
        let argument = argument.filter(|argument| !argument.is_empty()).ok_or("'sort_keys' expects 1 arg but received none")?;
        for input in inputs {
            let input = input.current();
            // Update descendants before their parents so commits retain selected sources.
            for selected in collect(argument, std::slice::from_ref(&input), vars, bindings)?.0.into_iter().rev() {
                sort_keys::sort(&selected.current(), vars)?;
            }
            if emit(input.current())?.is_break() {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Input));
    }
    if name == "explode"
        && let Some(argument) = argument
    {
        for input in inputs {
            let input = input.current();
            for selected in collect(argument, std::slice::from_ref(&input), vars, bindings)?.0 {
                let mut remaining = vars.max_value_bytes;
                explode::expand(&selected.current(), vars, &mut remaining, 0)?.commit(vars)?;
            }
            if emit(input.current())?.is_break() {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Input));
    }
    if matches!(name, ".." | "..." | "recurse") && argument.is_none() {
        for input in inputs {
            if emit(input.clone())?.is_break() {
                return Ok(ControlFlow::Break(()));
            }
            if input
                .style
                .as_ref()
                .is_some_and(|style| style.alias.is_some())
            {
                continue;
            }
            if name == "..." {
                if !matches!(&*input.value, JVal::Array(_) | JVal::Object(_)) {
                    continue;
                }
                let children = collect(".[]", std::slice::from_ref(input), vars, bindings)?.0;
                for child in children {
                    if matches!(&*input.value, JVal::Object(_))
                        && evaluate("key", std::slice::from_ref(&child), vars, bindings, emit)?.is_break()
                    {
                        return Ok(ControlFlow::Break(()));
                    }
                    if evaluate("...", std::slice::from_ref(&child), vars, bindings, emit)?.is_break() {
                        return Ok(ControlFlow::Break(()));
                    }
                }
            } else if matches!(&*input.value, JVal::Array(_) | JVal::Object(_))
                && evaluate(
                    ".[] | ..",
                    std::slice::from_ref(input),
                    vars,
                    bindings,
                    emit,
                )?
                .is_break()
            {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if name == "to_entries" && argument.is_none() {
        for input in inputs {
            let JVal::Object(entries) = &*input.value else {
                if evaluate(r#"[.[] | {"key": key, "value": .}]"#, std::slice::from_ref(input), vars, bindings, emit)?.is_break() {
                    return Ok(ControlFlow::Break(()));
                }
                continue;
            };
            let mut values = Vec::new();
            let mut style = super::yq_style::Style {
                bytes: size_of::<super::yq_style::Style>(),
                ..Default::default()
            };
            let mut remaining = vars.max_value_bytes;
            // Unlike .[], to_entries visits every pair, including duplicate names.
            for index in 0..entries.len() {
                let _ = evaluate(r#"{"key": key, "value": .}"#, &[input.entry(index)], vars, bindings, &mut |entry| {
                    charge(&entry.value, &mut remaining)?;
                    if let Some(child) = entry.style {
                        let key = index.to_string();
                        let bytes = child.bytes + key.len() + 2 * size_of::<(String, Rc<super::yq_style::Style>)>();
                        remaining = remaining.checked_sub(bytes).ok_or(JqFault::Limit("maxMemoryBytes"))?;
                        style.bytes = style.bytes.saturating_add(bytes);
                        style.children.insert(key, child);
                    }
                    values.push((*entry.value).clone());
                    Ok(ControlFlow::Continue(()))
                })?;
            }
            if emit(Candidate {
                source: None,
                value: Rc::new(JVal::Array(values)),
                style: Some(Rc::new(style)),
                scalar_text: None,
                root: false,
                ..input.clone()
            })?.is_break() {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if name == "with_entries"
        && let Some(argument) = argument
    {
        return evaluate(
            &format!("to_entries | map({argument}) | from_entries"),
            inputs,
            vars,
            bindings,
            emit,
        );
    }
    if matches!(name, "keys" | "keys_unsorted") && argument.is_none() {
        for input in inputs {
            if let JVal::Object(entries) = &*input.value {
                let mut children = BTreeMap::new();
                let values = entries
                    .iter()
                    .enumerate()
                    .map(|(index, (name, _))| {
                        let key = input.style.as_ref().and_then(|style| style.keys.get(index));
                        if let Some(style) = key.and_then(|key| key.style.clone()) {
                            children.insert(index.to_string(), style);
                        }
                        key.map_or_else(|| JVal::Str(name.clone()), |key| key.value.clone())
                    })
                    .collect();
                if emit(Candidate {
                    source: None,
                    value: Rc::new(JVal::Array(values)),
                    style: super::yq_style::Style::new(
                        None,
                        None,
                        None,
                        None,
                        false,
                        children,
                        None,
                        None,
                        false,
                        None,
                        None,
                        None,
                        Vec::new(),
                        None,
                        None,
                        false,
                    ),
                    key: None,
                    scalar_text: None,
                    root: false,
                    ..input.clone()
                })?
                .is_break()
                {
                    return Ok(ControlFlow::Break(()));
                }
            } else if visit_jq(expression, &input.value, vars, &mut |value| {
                emit(Candidate {
                    source: None,
                    value: Rc::new(value),
                    style: None,
                    scalar_text: None,
                    root: false,
                    ..input.clone()
                })
            })?
            .is_break()
            {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if name == "parent" {
        return parent::evaluate(expression, inputs, vars, emit);
    }
    if matches!(name, "path" | "key" | "is_key" | "iskey") && argument.is_none() {
        for input in inputs {
            let candidate = if name != "key" {
                Candidate {
                    source: None,
                    value: Rc::new(if name == "path" {
                        JVal::Array(input.native_path())
                    } else {
                        JVal::Bool(input.key_node == Some(true))
                    }),
                    path: input.replacement_path(),
                    key_node: None,
                    key_parsed: input.key_parsed,
                    parsed_children: false,
                    style: None,
                    scalar_text: None,
                    root: false,
                    missing: false,
                    ..input.clone()
                }
            } else {
                if input.key_node.is_some() {
                    continue;
                }
                let Some(key) = input.path.last() else {
                    continue;
                };
                input.mapping_key(key)
            };
            if emit(candidate)?.is_break() {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if matches!(name, "sort_by" | "group_by" | "unique_by")
        && let Some(argument) = argument
    {
        for input in inputs {
            if emit(sort_by::apply(input, name, argument, vars, bindings)?)?.is_break() {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if name == "map_values" {
        let Some(argument) = argument.filter(|argument| !argument.is_empty()) else {
            return Err("'map_values' expects 1 arg but received none".into());
        };
        for input in inputs {
            map_values::apply(input, argument, vars, bindings)?;
            if emit(input.current())?.is_break() {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if name == "map"
        && let Some(argument) = argument
    {
        for input in inputs {
            let flow = input.style.as_ref().is_some_and(|style| style.flow.get());
            if evaluate(
                &format!("[.[] | {argument}]"),
                std::slice::from_ref(input),
                vars,
                bindings,
                &mut |mut candidate| {
                    if flow {
                        let style = candidate.style.get_or_insert_with(|| {
                            Rc::new(super::yq_style::Style {
                                bytes: size_of::<super::yq_style::Style>(),
                                ..Default::default()
                            })
                        });
                        Rc::make_mut(style).flow.set(true);
                        let mut remaining = vars.max_value_bytes;
                        charge(&candidate.value, &mut remaining)?;
                        if style.bytes > remaining {
                            return Err(JqFault::Limit("maxMemoryBytes"));
                        }
                    }
                    emit(Candidate {
                        path: Vec::new(),
                        key_parsed: false,
                        key_quote: None,
                        key: None,
                        ..candidate
                    })
                },
            )?
            .is_break()
            {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if name == "select" {
        let Some(argument) = argument.filter(|argument| !argument.is_empty()) else {
            return Err("'select' expects 1 arg but received none".into());
        };
        for input in inputs {
            if evaluate(
                argument,
                std::slice::from_ref(input),
                vars,
                bindings,
                &mut |condition| {
                    if condition.truthy() {
                        emit(input.clone())
                    } else {
                        Ok(ControlFlow::Continue(()))
                    }
                },
            )?
            .is_break()
            {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if name == "not" && argument.is_none()
        || matches!(name, "any" | "all") && argument.is_none()
        || matches!(name, "any_c" | "all_c") && argument.is_some_and(|text| !text.is_empty())
    {
        for input in inputs {
            let result = if name == "not" {
                !input.truthy()
            } else {
                let all = matches!(name, "all" | "all_c");
                let JVal::Array(items) = &*input.value else {
                    return Err(format!(
                        "{} only supports arrays, was {}",
                        if all { "all" } else { "any" },
                        super::yq_tag(&input.value)
                    )
                    .into());
                };
                let mut result = all;
                for (index, value) in items.iter().enumerate() {
                    vars.remaining_loop_iterations.set(
                        vars.remaining_loop_iterations
                            .get()
                            .checked_sub(1)
                            .ok_or(JqFault::Limit("maxSteps"))?,
                    );
                    let member = input.selected(value.clone(), &index.to_string(), None);
                    let values = if let Some(argument) = argument {
                        collect(argument, std::slice::from_ref(&member), vars, bindings)?.0
                    } else {
                        vec![member]
                    };
                    if values
                        .first()
                        .is_some_and(|candidate| candidate.truthy() != all)
                    {
                        result = !all;
                        break;
                    }
                }
                result
            };
            if emit(Candidate {
                source: None,
                value: Rc::new(JVal::Bool(result)),
                path: input.replacement_path(),
                key_node: None,
                parsed_children: false,
                style: None,
                scalar_text: None,
                missing: false,
                root: false,
                ..input.clone()
            })?
            .is_break()
            {
                return Ok(ControlFlow::Break(()));
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    if name == "error" {
        let Some(argument) = argument.filter(|argument| !argument.is_empty()) else {
            return Err("'error' expects 1 arg but received none".into());
        };
        let candidates = collect(argument, inputs, vars, bindings)?.0;
        let Some(candidate) = candidates.first() else {
            return Err("aborted".into());
        };
        let message = candidate
            .style
            .as_ref()
            .and_then(|style| style.alias.as_ref().map(|alias| alias.name.as_str()))
            .or_else(|| candidate.scalar_spelling())
            .map(str::to_owned)
            .unwrap_or_else(|| match &*candidate.value {
                JVal::Array(_) | JVal::Object(_) => String::new(),
                value => value.to_raw_string(true, false),
            });
        return Err(JqFault::Error(1, JVal::Str(message)));
    }
    if let Some(variable) = expression.strip_prefix('$') {
        let end = variable
            .find(|c: char| c != '_' && !c.is_ascii_alphanumeric())
            .unwrap_or(variable.len());
        if let Some(candidate) = bindings.get(&variable[..end]) {
            let suffix = &variable[end..];
            if suffix.is_empty() {
                return emit(candidate.clone()).map(|flow| {
                    flow.map_continue(|()| MatchingList::Variable(variable[..end].into()))
                });
            }
            if suffix.starts_with(['.', '[']) {
                let path = if suffix.starts_with('[') {
                    format!(".{suffix}")
                } else {
                    suffix.into()
                };
                return evaluate(&path, std::slice::from_ref(candidate), vars, bindings, emit);
            }
        }
    }
    if jq_parser::binary(expression, true).is_none()
        && let Some(operand) = expression.strip_suffix('?')
    {
        let mut downstream = None;
        let result = evaluate(
            operand,
            inputs,
            vars,
            bindings,
            &mut |candidate| match emit(candidate) {
                Err(error) => {
                    downstream = Some(error);
                    Ok(ControlFlow::Break(()))
                }
                result => result,
            },
        );
        if let Some(error) = downstream {
            return Err(error);
        }
        return match result {
            Err(JqFault::Error(5, _) | JqFault::Input(_, _))
                if vars.inputs.borrow().file_error.is_none() =>
            {
                Ok(ControlFlow::Continue(MatchingList::Fresh))
            }
            result => result,
        };
    }
    if expression.starts_with(['.', '$', '(', '[', '{'])
        && jq_parser::binary(expression, true).is_none()
        && let Some((base, operator)) = jq_parser::subscript(expression)?
    {
        use jq_parser::Subscript;
        for input in inputs {
            let flow = match operator {
                Subscript::Field(key) => evaluate(
                    base,
                    std::slice::from_ref(input),
                    vars,
                    bindings,
                    &mut |candidate| {
                        if matches!(
                            &*candidate.value,
                            JVal::Bool(_) | JVal::Number(_, _) | JVal::Str(_)
                        ) {
                            return Ok(ControlFlow::Continue(()));
                        }
                        emit(candidate.lookup(&JVal::Str(key.into()), vars)?)
                    },
                ),
                Subscript::Iterate => evaluate(
                    base,
                    std::slice::from_ref(input),
                    vars,
                    bindings,
                    &mut |candidate| {
                        match &*candidate.value {
                            JVal::Array(items) => {
                                for (index, value) in items.iter().enumerate() {
                                    if emit(candidate.selected(value.clone(), &index.to_string(), None))?
                                        .is_break()
                                    {
                                        return Ok(ControlFlow::Break(()));
                                    }
                                }
                            }
                            JVal::Object(items) => {
                                let last: BTreeMap<_, _> = items
                                    .iter()
                                    .enumerate()
                                    .map(|(index, (name, _))| (name, index))
                                    .collect();
                                for (index, (name, _)) in items.iter().enumerate() {
                                    if last.get(name) != Some(&index) {
                                        continue;
                                    }
                                    if emit(candidate.entry(index))?.is_break() {
                                        return Ok(ControlFlow::Break(()));
                                    }
                                }
                            }
                            _ => {}
                        }
                        Ok(ControlFlow::Continue(()))
                    },
                ),
                Subscript::Index(filter) => evaluate(
                    filter,
                    std::slice::from_ref(input),
                    vars,
                    bindings,
                    &mut |key| {
                        evaluate(
                            base,
                            std::slice::from_ref(input),
                            vars,
                            bindings,
                            &mut |candidate| {
                                if matches!(
                                    &*candidate.value,
                                    JVal::Bool(_) | JVal::Number(_, _) | JVal::Str(_)
                                ) {
                                    return Ok(ControlFlow::Continue(()));
                                }
                                let selected = match &*key.value {
                                    JVal::Object(bounds)
                                        if matches!(
                                            &*candidate.value,
                                            JVal::Null | JVal::Str(_) | JVal::Array(_)
                                        ) =>
                                    {
                                        let bound = |name| match bounds
                                            .iter()
                                            .find(|(key, _)| key == name)
                                            .map(|(_, value)| value)
                                        {
                                            Some(value @ JVal::Null) => Ok(value),
                                            Some(value @ JVal::Number(n, _))
                                                if n.is_finite() || n.is_nan() =>
                                            {
                                                Ok(value)
                                            }
                                            _ => Err("Array/string slice indices must be integers"),
                                        };
                                        candidate.sliced(bound("start")?, bound("end")?)?
                                    }
                                    JVal::Array(_)
                                        if matches!(&*candidate.value, JVal::Array(_)) =>
                                    {
                                        Candidate {
                                            source: None,
                                            value: Rc::new(super::jq_index::indices(
                                                &candidate.value,
                                                &key.value,
                                            )?),
                                            style: None,
                                            scalar_text: None,
                                            root: false,
                                            ..candidate
                                        }
                                    }
                                    _ => candidate.lookup(&key.value, vars)?,
                                };
                                emit(selected)
                            },
                        )
                        .map(|flow| flow.map_continue(|_| ()))
                    },
                ),
                Subscript::Slice(start, end) => evaluate(
                    base,
                    std::slice::from_ref(input),
                    vars,
                    bindings,
                    &mut |candidate| {
                        let bound = |expression: &str| -> Result<JVal, JqFault> {
                            if expression.is_empty() {
                                return Ok(JVal::Null);
                            }
                            let matches = collect(
                                expression,
                                std::slice::from_ref(&candidate),
                                vars,
                                bindings,
                            )?
                            .0;
                            if matches.len() != 1 {
                                return Err(format!(
                                    "expected to find 1 number, got {} instead",
                                    matches.len()
                                )
                                .into());
                            }
                            let value = &matches[0];
                            let text = value
                                .scalar_text
                                .as_deref()
                                .map(str::to_owned)
                                .or_else(|| {
                                    value.style.as_ref().and_then(|style| {
                                        style
                                            .typed
                                            .as_ref()
                                            .map(|(_, text)| text.clone())
                                            .or_else(|| {
                                                style
                                                    .float
                                                    .as_ref()
                                                    .map(|scalar| scalar.text.clone())
                                            })
                                            .or_else(|| {
                                                style
                                                    .null
                                                    .as_ref()
                                                    .map(|scalar| scalar.text.clone())
                                            })
                                    })
                                })
                                .unwrap_or_else(|| value.value.to_raw_string(true, false));
                            let index = text.parse::<i64>().map_err(|error| {
                                let reason = if matches!(
                                    error.kind(),
                                    std::num::IntErrorKind::PosOverflow
                                        | std::num::IntErrorKind::NegOverflow
                                ) {
                                    "value out of range"
                                } else {
                                    "invalid syntax"
                                };
                                format!(
                                    "strconv.ParseInt: parsing {}: {reason}",
                                    JVal::Str(text).to_json_string(true, false, 0)
                                )
                            })?;
                            Ok(JVal::Number(index as f64, None))
                        };
                        emit(candidate.sliced(&bound(start)?, &bound(end)?)?)
                    },
                ),
            }?;
            if flow.is_break() {
                return Ok(flow);
            }
        }
        return Ok(ControlFlow::Continue(MatchingList::Fresh));
    }
    for input in inputs {
        let yq = vars.yq.unwrap();
        if expression == "length" {
            let alias = input.style.as_ref().is_some_and(|style| style.alias.is_some());
            let tag = input.style.as_ref().and_then(|style| {
                style.custom_tag.as_deref().or_else(|| style.typed.as_ref().map(|(tag, _)| *tag))
                    .or_else(|| style.null.as_ref().map(|_| "!!null"))
            }).unwrap_or_else(|| super::yq_tag(&input.value));
            let length = if alias {
                0
            } else {
                match &*input.value {
                    JVal::Array(items) => items.len(),
                    // Parsed YAML retains duplicate mapping keys in its style metadata.
                    JVal::Object(entries) => input.style.as_ref().map_or(entries.len(), |style| entries.len().max(style.keys.len())),
                    _ if tag == "!!null" => 0,
                    JVal::Str(text) => text.len(),
                    value => input.scalar_spelling().map_or_else(|| value.to_raw_string(true, false).len(), str::len),
                }
            };
            if emit(Candidate {
                source: None,
                value: Rc::new(JVal::Number(length as f64, None)),
                path: input.replacement_path(),
                key_node: None,
                parsed_children: false,
                scalar_text: None,
                style: None,
                missing: false,
                root: false,
                ..input.clone()
            })?.is_break() {
                return Ok(ControlFlow::Break(()));
            }
            continue;
        }
        if expression == "from_json" {
            let JVal::Str(text) = &*input.value else {
                return Err(format!("cannot decode {}, can only decode strings", input.assignment_tag()).into());
            };
            let mut remaining = vars.max_value_bytes;
            for value in parse_json(text)? {
                charge(&value, &mut remaining)?;
                if emit(Candidate {
                    source: None,
                    value: Rc::new(value),
                    path: input.replacement_path(),
                    key_node: None,
                    parsed_children: false,
                    style: None,
                    scalar_text: None,
                    missing: false,
                    root: false,
                    ..input.clone()
                })?.is_break() {
                    return Ok(ControlFlow::Break(()));
                }
            }
            continue;
        }
        if name == "to_json" {
            let indent = argument.unwrap_or("2").parse::<usize>()
                .map_err(|_| JqFault::Limit("maxMemoryBytes"))?;
            let mut remaining = vars.max_value_bytes;
            remaining = remaining.checked_sub(indent).ok_or(JqFault::Limit("maxMemoryBytes"))?;
            let expanded = explode::expand(&input.current(), vars, &mut remaining, 0)?;
            let value = json_value((*expanded.value).clone(), expanded.style.as_deref())?;
            if let Some(error) = json_number_error(&value, 0) {
                return Err(error.into());
            }
            let mut text = String::new();
            super::JsonFormat {
                indent: &" ".repeat(indent),
                strings: super::JsonStrings::Yq,
                color: false,
                sort_keys: false,
            }.write(&value, 0, &mut super::json_format::LimitedText { text: &mut text, remaining: &mut remaining })
                .map_err(|_| JqFault::Limit("maxMemoryBytes"))?;
            if indent > 0 {
                remaining.checked_sub(1).ok_or(JqFault::Limit("maxMemoryBytes"))?;
                text.push('\n');
            }
            if emit(Candidate {
                source: None,
                value: Rc::new(JVal::Str(text)),
                path: input.replacement_path(),
                key_node: None,
                parsed_children: false,
                style: None,
                scalar_text: None,
                missing: false,
                root: false,
                ..input.clone()
            })?.is_break() {
                return Ok(ControlFlow::Break(()));
            }
            continue;
        }
        if expression == "to_number" {
            let alias = input.style.as_ref().is_some_and(|style| style.alias.is_some());
            let tag = if alias { "" } else {
                input.style.as_ref().and_then(|style| style.custom_tag.as_deref()
                    .or_else(|| style.typed.as_ref().map(|(tag, _)| *tag))
                    .or_else(|| style.float.as_ref().map(|_| "!!float")))
                    .unwrap_or_else(|| super::yq_tag(&input.value))
            };
            if matches!(tag, "!!int" | "!!float") {
                if emit(input.clone())?.is_break() { return Ok(ControlFlow::Break(())); }
                continue;
            }
            let text = (!alias && !matches!(&*input.value, JVal::Array(_) | JVal::Object(_)))
                .then(|| input.scalar_spelling().map(str::to_owned)
                    .unwrap_or_else(|| input.value.to_raw_string(true, false)));
            let converted = text.as_deref().and_then(|text| {
                integer(text).ok().map(|value| (value, "!!int"))
                    .or_else(|| parse_scalar_float(text).ok().map(|value| (JVal::Number(value, None), "!!float")))
            });
            let Some((value, tag)) = converted else {
                return Err(format!("cannot convert node{} at path {} of tag {} to number",
                    text.map(|text| format!(" value [{text}]")).unwrap_or_default(), input.nice_path(), tag).into());
            };
            let text = text.unwrap();
            let mut remaining = vars.max_value_bytes;
            charge(&value, &mut remaining)?;
            remaining.checked_sub(text.len()).ok_or(JqFault::Limit("maxMemoryBytes"))?;
            let (float, typed) = if tag == "!!float" {
                (Some(super::yq_style::ScalarStyle { tagged: false.into(), text }), None)
            } else {
                (None, Some((tag, text)))
            };
            let style = super::yq_style::Style::new(
                None, None, None, None, false, BTreeMap::new(), float, None, false,
                None, None, typed, Vec::new(), None, None, false,
            );
            if emit(Candidate {
                source: None, value: Rc::new(value), path: input.replacement_path(),
                key_node: None, parsed_children: false, style, scalar_text: None,
                missing: false, root: false, ..input.clone()
            })?.is_break() { return Ok(ControlFlow::Break(())); }
            continue;
        }
        if matches!(expression, "tostring" | "to_string") {
            let alias = input.style.as_ref().is_some_and(|style| style.alias.is_some());
            let text = if alias || matches!(&*input.value, JVal::Array(_) | JVal::Object(_)) {
                let mut remaining = vars.max_value_bytes;
                charge(&input.value, &mut remaining)?;
                charge_yaml_padding(&input.value, 0, yq.yaml_indent, &mut remaining)?;
                super::jval_to_yaml(
                    &input.value, 0, yq.yaml_indent, &BTreeMap::new(), "",
                    input.style.as_deref(), false, yq.compact_sequence, 0,
                ).trim_end_matches('\n').to_owned()
            } else {
                input.scalar_spelling().map(str::to_owned)
                    .unwrap_or_else(|| input.value.to_raw_string(true, false))
            };
            let string = !alias && matches!(&*input.value, JVal::Str(_))
                && input.style.as_ref().is_none_or(|style| style.custom_tag.is_none()
                    && style.typed.as_ref().is_none_or(|(tag, _)| *tag == "!!str"));
            let style = super::yq_style::Style::new(
                (!string).then_some(super::yq_style::Quote::Double), None, None, None,
                false, BTreeMap::new(), None, None, false, None, None, None,
                Vec::new(), None, None, false,
            );
            let value = JVal::Str(text);
            let mut remaining = vars.max_value_bytes;
            charge(&value, &mut remaining)?;
            if emit(Candidate {
                source: None,
                value: Rc::new(value),
                path: input.replacement_path(),
                key_node: None,
                parsed_children: false,
                style,
                scalar_text: None,
                missing: false,
                root: false,
                ..input.clone()
            })?.is_break() {
                return Ok(ControlFlow::Break(()));
            }
            continue;
        }
        if matches!(expression, "tag" | "type" | "kind")
            && let Some(tag) = input.style.as_ref().and_then(|style| {
                if style.alias.is_some() {
                    return Some(if expression == "kind" { "alias" } else { "" });
                }
                if expression == "kind" {
                    return None;
                }
                style
                    .custom_tag
                    .as_deref()
                    .or_else(|| style.typed.as_ref().map(|(tag, _)| *tag))
                    .or_else(|| style.float.as_ref().map(|_| "!!float"))
            })
        {
            if emit(Candidate {
                source: None,
                value: Rc::new(JVal::Str(tag.into())),
                path: input.replacement_path(),
                key_node: None,
                parsed_children: false,
                scalar_text: None,
                style: None,
                missing: false,
                root: false,
                ..input.clone()
            })?
            .is_break()
            {
                return Ok(ControlFlow::Break(()));
            }
            continue;
        }
        yq.next
            .set(input.document.map_or(yq.docs.len() + 1, |index| index + 1));
        let preserves_input = expression == "."
            || expression.starts_with("select(")
            || super::yq_references::keeps_root(expression);
        let default_origin = super::parse_single_json_strict(expression).is_ok()
            || matches!(
                expression,
                "documentIndex"
                    | "document_index"
                    | "di"
                    | "fileIndex"
                    | "file_index"
                    | "fi"
                    | "filename"
            );
        if visit_jq(expression, &input.value, vars, &mut |value| {
            let style = if matches!(expression, "reverse" | "sort") && matches!(&*input.value, JVal::Array(_)) {
                let JVal::Array(items) = &*input.value else {
                    unreachable!()
                };
                super::yq_style::Style::new(
                    None,
                    None,
                    None,
                    None,
                    false,
                    input.style.as_ref().map_or_else(BTreeMap::new, |style| {
                        let mut order: Vec<_> = (0..items.len()).collect();
                        if expression == "reverse" {
                            order.reverse();
                        } else {
                            order.sort_by(|a, b| super::sort_jval(&items[*a], &items[*b]));
                        }
                        order.into_iter().enumerate()
                            .filter_map(|(index, original)| {
                                style
                                    .children
                                    .get(&original.to_string())
                                    .map(|child| (index.to_string(), child.clone()))
                            })
                            .collect()
                    }),
                    None,
                    None,
                    false,
                    None,
                    None,
                    None,
                    Vec::new(),
                    None,
                    None,
                    false,
                )
            } else if expression == "from_entries" {
                let mut children = BTreeMap::new();
                let mut keys = Vec::new();
                if let (JVal::Array(entries), JVal::Object(output)) = (&*input.value, &value) {
                    let entries = entries.iter().enumerate().filter_map(|(index, entry)| {
                        if let JVal::Object(fields) = entry {
                            Some((index, fields))
                        } else {
                            None
                        }
                    });
                    for ((index, fields), (name, _)) in entries.zip(output) {
                        let style = input
                            .style
                            .as_ref()
                            .and_then(|style| style.children.get(&index.to_string()));
                        let key_field = ["key", "Key", "name", "Name"].into_iter().find(|alias| {
                            fields.iter().any(|(name, value)| {
                                name == alias && (*alias == "Name" || value.is_truthy())
                            })
                        });
                        keys.push(super::yq_style::Key {
                                value_style: None,
                            value: JVal::Str(name.clone()),
                            style: key_field.and_then(|key| {
                                style.and_then(|style| style.children.get(key)).cloned()
                            }),
                        });
                        let value_field = ["value", "Value"]
                            .into_iter()
                            .find(|alias| fields.iter().any(|(name, _)| name == alias));
                        if let Some(child) = value_field
                            .and_then(|key| style.and_then(|style| style.children.get(key)))
                        {
                            children.insert(name.clone(), child.clone());
                        }
                    }
                }
                super::yq_style::Style::new(
                    None, None, None, None, false, children, None, None, false, None, None, None,
                    keys, None, None, false,
                )
            } else if preserves_input || name == "del" {
                input
                    .style
                    .as_ref()
                    .and_then(|style| style.updated(&input.value, &value))
            } else {
                None
            };
            emit(Candidate {
                source: if preserves_input {
                    input.source.clone()
                } else {
                    None
                },
                value: Rc::new(value),
                missing: preserves_input && input.missing,
                path: if default_origin {
                    Vec::new()
                } else if preserves_input {
                    input.path.clone()
                } else {
                    input.replacement_path()
                },
                key_node: if preserves_input {
                    input.key_node
                } else {
                    None
                },
                key_parsed: !default_origin && input.key_parsed,
                key: if default_origin {
                    None
                } else {
                    input.key.clone()
                },
                key_quote: if default_origin {
                    None
                } else {
                    input.key_quote
                },
                parsed_children: preserves_input && input.parsed_children,
                document: input.document,
                root: input.root && preserves_input,
                origin: if default_origin { 0 } else { input.origin },
                style,
                scalar_text: if preserves_input || name == "del" {
                    input.scalar_text.clone()
                } else {
                    None
                },
            })
        })?
        .is_break()
        {
            return Ok(ControlFlow::Break(()));
        }
    }
    Ok(ControlFlow::Continue(MatchingList::Fresh))
}
