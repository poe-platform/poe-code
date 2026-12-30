//! YAML presentation follows nodes, including equal values with different styles.
use super::JVal;
use config_mutations_rust::yaml::document::{self, Kind};
use std::{
    cell::{Cell, RefCell},
    collections::BTreeMap,
    rc::Rc,
};

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Quote {
    Single,
    Double,
}

#[derive(Clone)]
pub(super) struct ScalarStyle {
    pub tagged: Cell<bool>,
    pub text: String,
}

#[derive(Clone)]
pub(super) struct Key {
    // Duplicate names need independent value presentation, including an unstyled value.
    pub value_style: Option<Option<Rc<Style>>>,
    pub value: JVal,
    pub style: Option<Rc<Style>>,
}

#[derive(Clone)]
pub(super) struct Alias {
    pub name: String,
    pub path: Vec<JVal>,
    pub source: Option<Rc<RefCell<super::yq_sequence::Source>>>,
}

#[derive(Clone, Default)]
pub(super) struct Style {
    pub quote: Cell<Option<Quote>>,
    pub tagged: Cell<bool>,
    pub block: Cell<Option<char>>,
    pub key_quote: Cell<Option<Quote>>,
    pub alias: Option<Alias>,
    pub anchor: Option<String>,
    pub flow: Cell<bool>,
    pub float: Option<ScalarStyle>,
    pub null: Option<ScalarStyle>,
    pub string_tagged: Cell<bool>,
    pub custom_tag: Option<String>,
    pub typed: Option<(&'static str, String)>,
    pub children: BTreeMap<String, Rc<Style>>,
    pub bytes: usize,
    pub scalar_text: Option<Rc<str>>,
    // Entry order preserves distinct YAML keys with the same JSON spelling.
    pub keys: Vec<Key>,
    pub line_comment: Option<String>,
    pub head_comment: String,
    pub document_header: String,
    pub empty_document: bool,
}

impl Style {
    pub fn entry_style(&self, name: &str, index: usize) -> Option<&Rc<Style>> {
        match self.keys.get(index).and_then(|key| key.value_style.as_ref()) {
            Some(style) => style.as_ref(),
            None => self.children.get(name),
        }
    }

    pub fn validate_anchors(&self) -> Result<(), String> {
        if self.alias.is_some() {
            return Ok(());
        }
        if self.anchor.as_ref().is_some_and(|name| {
            name.chars()
                .any(|c| !c.is_ascii_graphic() || matches!(c, ',' | '[' | ']' | '{' | '}'))
        }) {
            return Err("yaml: anchor value must contain valid characters only".into());
        }
        for style in self
            .children
            .values()
            .chain(self.keys.iter().filter_map(|key| key.style.as_ref()))
            .chain(self.keys.iter().filter_map(|key| key.value_style.as_ref().and_then(Option::as_ref)))
        {
            style.validate_anchors()?;
        }
        Ok(())
    }

    pub fn with_name(
        source: Option<&Self>,
        value: &JVal,
        name: &str,
    ) -> Result<Self, super::JqFault> {
        if ![
            "", "single", "double", "literal", "folded", "flow", "tagged",
        ]
        .contains(&name)
        {
            return Err(format!("unknown style {name}").into());
        }
        let style = source.cloned().unwrap_or(Self {
            bytes: size_of::<Self>(),
            ..Self::default()
        });
        style.tagged.set(name == "tagged");
        style.quote.set(match name {
            "single" => Some(Quote::Single),
            "double" => Some(Quote::Double),
            _ => None,
        });
        style.block.set(match name {
            "literal" => Some('|'),
            "folded" => Some('>'),
            _ => None,
        });
        style.flow.set(name == "flow");
        style
            .string_tagged
            .set(name == "tagged" && matches!(value, JVal::Str(_)));
        if let Some(float) = &style.float {
            float.tagged.set(name == "tagged");
        }
        if let Some(null) = &style.null {
            null.tagged.set(name == "tagged");
        }
        Ok(style)
    }
    pub fn name(&self) -> &'static str {
        if self.alias.is_some() {
            return "";
        }
        let style = match (self.quote.get(), self.block.get(), self.flow.get()) {
            (Some(Quote::Single), _, _) => "single",
            (Some(Quote::Double), _, _) => "double",
            (_, Some('|'), _) => "literal",
            (_, Some('>'), _) => "folded",
            (_, _, true) => "flow",
            _ => "",
        };
        if self.tagged.get() {
            if style.is_empty() {
                "tagged"
            } else {
                "<unknown>"
            }
        } else {
            style
        }
    }

    // The replacement owns its children and scalar spelling. Keep an existing
    // target style, or inherit the source style when the target has none.
    pub fn assigned(
        target: Option<&Self>,
        source: Option<&Self>,
        value: &JVal,
        keep_target_style: bool,
    ) -> Option<Rc<Self>> {
        let presentation = if keep_target_style { target } else { source };
        let mut result = Self::new(
            presentation
                .and_then(|style| style.quote.get())
                .or_else(|| {
                    source
                        .and_then(|style| style.quote.get())
                        .filter(|_| presentation.is_none_or(|style| style.block.get().is_none()))
                }),
            target.and_then(|style| style.key_quote.get()),
            presentation.and_then(|style| style.alias.clone()),
            presentation.and_then(|style| style.anchor.clone()),
            presentation.is_some_and(|style| {
                style.flow.get()
                    && (style.custom_tag.is_some()
                        || style
                            .typed
                            .as_ref()
                            .map_or(super::yq_tag(value), |(tag, _)| *tag)
                            == source.map_or(super::yq_tag(value), |source| {
                                source.custom_tag.as_deref().unwrap_or_else(|| {
                                    source
                                        .typed
                                        .as_ref()
                                        .map_or(super::yq_tag(value), |(tag, _)| *tag)
                                })
                            }))
            }) || source.is_some_and(|style| style.flow.get()),
            source.map_or_else(BTreeMap::new, |style| style.children.clone()),
            source.and_then(|style| style.float.clone()).or_else(|| {
                presentation
                    .and_then(|style| style.float.clone())
                    .filter(|_| super::yq_tag(value) == "!!float")
            }),
            presentation
                .and_then(|style| style.null.clone())
                .or_else(|| source.and_then(|style| style.null.clone()))
                .map(|mut null| {
                    null.text = source
                        .and_then(|style| style.null.as_ref())
                        .map_or_else(|| "null".to_string(), |null| null.text.clone());
                    null
                })
                .filter(|_| matches!(value, JVal::Null)),
            matches!(value, JVal::Str(_))
                && !presentation.is_some_and(|style| style.custom_tag.is_some())
                && (presentation.is_some_and(|style| style.string_tagged.get())
                    || source.is_some_and(|style| style.string_tagged.get())),
            presentation
                .and_then(|style| style.block.get())
                .or_else(|| {
                    source
                        .and_then(|style| style.block.get())
                        .filter(|_| presentation.is_none_or(|style| style.quote.get().is_none()))
                }),
            presentation
                .and_then(|style| style.custom_tag.clone())
                .or_else(|| source.and_then(|style| style.custom_tag.clone())),
            source.and_then(|style| style.typed.clone()).or_else(|| {
                presentation
                    .and_then(|style| style.typed.as_ref())
                    .filter(|(tag, _)| *tag == super::yq_tag(value))
                    .map(|(tag, _)| (*tag, value.to_raw_string(true, false)))
            }),
            source.map_or_else(Vec::new, |style| style.keys.clone()),
            source.and_then(|style| style.scalar_text.clone()),
            source.and_then(|s| s.line_comment.clone()).or_else(|| {
                target.filter(|_| keep_target_style).and_then(|s| s.line_comment.clone())
            }),
            presentation.is_some_and(|style| style.tagged.get())
                || source.is_some_and(|style| style.tagged.get()),
        );
        if let Some(document) = target
            && (!document.document_header.is_empty() || document.empty_document)
        {
            let style = Rc::make_mut(result.get_or_insert_with(Rc::default));
            style.document_header = document.document_header.clone();
            style.empty_document = document.empty_document;
            style.bytes = style.bytes.saturating_add(document.document_header.len());
        }
        if let Some(source) = presentation.or(source)
            && !source.head_comment.is_empty()
        {
            let style = Rc::make_mut(result.get_or_insert_with(|| Rc::new(Self {
                bytes: size_of::<Self>(),
                ..Default::default()
            })));
            style.head_comment = source.head_comment.clone();
            style.bytes = style.bytes.saturating_add(source.head_comment.len());
        }
        result
    }

    pub fn new(
        quote: Option<Quote>,
        key_quote: Option<Quote>,
        alias: Option<Alias>,
        anchor: Option<String>,
        flow: bool,
        children: BTreeMap<String, Rc<Style>>,
        float: Option<ScalarStyle>,
        null: Option<ScalarStyle>,
        string_tagged: bool,
        block: Option<char>,
        custom_tag: Option<String>,
        typed: Option<(&'static str, String)>,
        keys: Vec<Key>,
        scalar_text: Option<Rc<str>>,
        line_comment: Option<String>,
        tagged: bool,
    ) -> Option<Rc<Self>> {
        if !tagged
            && quote.is_none()
            && key_quote.is_none()
            && alias.is_none()
            && anchor.is_none()
            && !flow
            && children.is_empty()
            && float.is_none()
            && null.is_none()
            && !string_tagged
            && block.is_none()
            && custom_tag.is_none()
            && typed.is_none()
            && keys.is_empty()
            && scalar_text.is_none()
            && line_comment.is_none()
        {
            return None;
        }
        let bytes = children.iter().fold(
            size_of::<Self>()
                + scalar_text.as_ref().map_or(0, |text| text.len())
                + alias.as_ref().map_or(0, |alias| {
                    alias.name.len().saturating_add(
                        alias
                            .path
                            .iter()
                            .map(|key| {
                                size_of::<JVal>()
                                    + if let JVal::Str(key) = key {
                                        key.len()
                                    } else {
                                        0
                                    }
                            })
                            .sum::<usize>(),
                    )
                })
                + anchor.as_ref().map_or(0, String::len),
            |bytes, (key, child)| {
                bytes
                    .saturating_add(key.len())
                    .saturating_add(2 * size_of::<(String, Rc<Style>)>())
                    .saturating_add(child.bytes)
            },
        );
        let bytes = bytes.saturating_add(float.as_ref().map_or(0, |float| float.text.len()));
        let bytes = bytes.saturating_add(null.as_ref().map_or(0, |null| null.text.len()));
        let bytes = bytes.saturating_add(custom_tag.as_ref().map_or(0, String::len));
        let bytes = bytes.saturating_add(typed.as_ref().map_or(0, |(_, text)| text.len()));
        let bytes = keys.iter().fold(bytes, |bytes, key| {
            bytes
                .saturating_add(size_of::<Key>())
                .saturating_add(match &key.value {
                    JVal::Str(value) => value.len(),
                    JVal::Number(_, Some(text)) => text.text().len(),
                    JVal::Array(_) | JVal::Object(_) => {
                        let mut remaining = usize::MAX;
                        super::yq_sequence::charge(&key.value, &mut remaining)
                            .map_or(usize::MAX, |()| usize::MAX - remaining)
                    }
                    _ => 0,
                })
                .saturating_add(key.style.as_ref().map_or(0, |style| style.bytes))
                .saturating_add(key.value_style.as_ref().and_then(Option::as_ref).map_or(0, |style| style.bytes))
        });
        let bytes = bytes.saturating_add(line_comment.as_ref().map_or(0, String::len));
        Some(Rc::new(Self {
            quote: Cell::new(quote),
            tagged: Cell::new(tagged),
            block: Cell::new(block),
            key_quote: Cell::new(key_quote),
            alias,
            anchor,
            flow: Cell::new(flow),
            float,
            null,
            string_tagged: Cell::new(string_tagged),
            custom_tag,
            typed,
            line_comment,
            head_comment: String::new(),
            document_header: String::new(),
            empty_document: false,
            children,
            bytes,
            scalar_text,
            keys,
        }))
    }

    // Merging a map into null creates block maps recursively, while sequences
    // and their contents keep their original presentation.
    pub fn merged_into_null(self: &Rc<Self>, value: &JVal) -> Option<Rc<Self>> {
        let JVal::Object(items) = value else {
            return Some(self.clone());
        };
        Self::new(
            None,
            self.key_quote.get(),
            self.alias.clone(),
            self.anchor.clone(),
            false,
            items
                .iter()
                .filter_map(|(key, value)| {
                    self.children
                        .get(key)?
                        .merged_into_null(value)
                        .map(|style| (key.clone(), style))
                })
                .collect(),
            None,
            None,
            false,
            None,
            self.custom_tag.clone(),
            self.typed.clone(),
            self.keys.clone(),
            self.scalar_text.clone(),
            self.line_comment.clone(),
            self.tagged.get(),
        )
    }

    pub fn clear(&self, value: &JVal, pretty: bool) {
        fn legacy_boolean(value: &str) -> bool {
            ["y", "yes", "n", "no", "on", "off"]
                .iter()
                .any(|word| value.eq_ignore_ascii_case(word))
        }
        if pretty
            && self.alias.is_none()
            && matches!(value, JVal::Str(text) if legacy_boolean(text))
        {
            return;
        }
        self.quote.set(None);
        self.tagged.set(false);
        self.block.set(None);
        self.flow.set(false);
        self.string_tagged.set(false);
        for key in &self.keys {
            if let Some(style) = &key.style {
                style.clear(&key.value, pretty);
            }
        }
        if let Some(float) = &self.float {
            float.tagged.set(false);
        }
        if let Some(null) = &self.null {
            null.tagged.set(false);
        }
        // Recursive style assignment visits aliases without following their targets.
        if self.alias.is_none() {
            match value {
                JVal::Object(items) => {
                    for (index, (key, value)) in items.iter().enumerate() {
                        if let Some(child) = self.entry_style(key, index) {
                            if !pretty || !legacy_boolean(key) {
                                child.key_quote.set(None);
                            }
                            child.clear(value, pretty);
                        }
                    }
                }
                JVal::Array(items) => {
                    for (index, value) in items.iter().enumerate() {
                        if let Some(child) = self.children.get(&index.to_string()) {
                            child.clear(value, pretty);
                        }
                    }
                }
                _ => {}
            }
        }
    }

    pub fn updated(self: &Rc<Self>, before: &JVal, after: &JVal) -> Option<Rc<Self>> {
        let same_number = match (before, after) {
            (JVal::Number(_, Some(before)), JVal::Number(_, Some(after))) => {
                std::sync::Arc::ptr_eq(before, after)
            }
            (JVal::Number(_, _), JVal::Number(_, _)) => {
                self.float.is_none() && self.scalar_text.is_none()
            }
            _ => true,
        };
        let unchanged = before == after && same_number;
        if unchanged && self.children.is_empty() {
            return Some(self.clone());
        }
        fn child<'a>(value: &'a JVal, key: &str) -> Option<&'a JVal> {
            match value {
                JVal::Object(items) => items
                    .iter()
                    .find(|(name, _)| name == key)
                    .map(|(_, value)| value),
                JVal::Array(items) => key.parse::<usize>().ok().and_then(|index| items.get(index)),
                _ => None,
            }
        }
        let children: BTreeMap<_, _> = self
            .children
            .iter()
            .filter_map(|(key, style)| {
                let style = style.updated(child(before, key)?, child(after, key)?)?;
                Some((key.clone(), style))
            })
            .collect();
        if unchanged
            && children.len() == self.children.len()
            && children.iter().all(|(key, child)| {
                self.children
                    .get(key)
                    .is_some_and(|before| Rc::ptr_eq(child, before))
            })
        {
            return Some(self.clone());
        }
        let keys = match (before, after) {
            (JVal::Object(before), JVal::Object(after)) => {
                let mut keys: BTreeMap<_, std::collections::VecDeque<_>> = BTreeMap::new();
                for ((name, value), key) in before.iter().zip(&self.keys) {
                    keys.entry(name).or_default().push_back((value, key));
                }
                after
                    .iter()
                    .map(|(name, value)| {
                        keys.get_mut(name)
                            .and_then(|keys| keys.pop_front())
                            .map(|(previous, key)| {
                                let mut key = key.clone();
                                if let Some(style) = &mut key.value_style {
                                    *style = style
                                        .as_ref()
                                        .and_then(|style| style.updated(previous, value));
                                }
                                key
                            })
                            .unwrap_or_else(|| Key {
                                value_style: None,
                                value: JVal::Str(name.clone()),
                                style: None,
                            })
                    })
                    .collect()
            }
            _ => Vec::new(),
        };
        // A replaced alias is now an ordinary value, even if its source node
        // survives elsewhere in the output tree.
        let keeps_float = self.float.is_some() && super::yq_tag(after) == "!!float";
        let float = if keeps_float {
            self.float.as_ref().map(|float| ScalarStyle {
                tagged: float.tagged.clone(),
                text: if unchanged {
                    float.text.clone()
                } else {
                    after.to_raw_string(true, false)
                },
            })
        } else {
            None
        };
        Self::new(
            if !keeps_float && super::yq_tag(before) != super::yq_tag(after) {
                None
            } else {
                self.quote.get()
            },
            self.key_quote.get(),
            if unchanged { self.alias.clone() } else { None },
            self.anchor.clone(),
            self.flow.get() && super::yq_tag(before) == super::yq_tag(after),
            children,
            float,
            if matches!(after, JVal::Null) {
                self.null.clone()
            } else {
                None
            },
            self.string_tagged.get() && matches!(after, JVal::Str(_)),
            if matches!(after, JVal::Str(_)) {
                self.block.get()
            } else {
                None
            },
            self.custom_tag.clone(),
            self.typed
                .as_ref()
                .filter(|(tag, _)| *tag == super::yq_tag(after))
                .map(|(tag, text)| {
                    (
                        *tag,
                        if unchanged {
                            text.clone()
                        } else {
                            after.to_raw_string(true, false)
                        },
                    )
                }),
            keys,
            if unchanged || matches!((before, after), (JVal::Object(_), JVal::Object(_))) {
                self.scalar_text.clone()
            } else {
                self.scalar_text
                    .as_ref()
                    .filter(|text| text.starts_with("0o") && super::yq_tag(after) == "!!int")
                    .and_then(|_| after.to_raw_string(true, false).parse::<i64>().ok())
                    .map(|value| {
                        Rc::from(format!(
                            "0o{}{:o}",
                            if value < 0 { "-" } else { "" },
                            value.unsigned_abs()
                        ))
                    })
            },
            self.line_comment.clone(),
            self.tagged.get(),
        )
    }
}

pub(super) fn parse(source: &str) -> Option<Rc<Style>> {
    let source: Vec<_> = source.encode_utf16().collect();
    let doc = document::scan_yq(&source).ok()?;
    let quoted = |id: usize| {
        let node = &doc.nodes[id];
        if !node.quoted {
            return None;
        }
        match source.get(node.start) {
            Some(39) => Some(Quote::Single),
            Some(34) => Some(Quote::Double),
            _ => None,
        }
    };
    let line_comment = |id: usize| {
        let node = &doc.nodes[id];
        if node.flow {
            let end = source[node.end..].iter().position(|unit| *unit == 10)
                .map_or(source.len(), |offset| node.end + offset);
            let tail = String::from_utf16_lossy(&source[node.end..end]);
            let comment = tail.trim_start_matches([' ', '\t', '\r']);
            return comment.starts_with('#').then(|| comment.to_owned());
        }
        if node.kind != Kind::Scalar {
            return None;
        }
        let span = String::from_utf16_lossy(&source[node.start..node.end]);
        let line = span.lines().next()?;
        let content = super::strip_yaml_comment(line);
        let comment = line[content.len()..].trim_start();
        comment.starts_with('#').then(|| comment.to_owned())
    };
    let head_comment = |id: usize| {
        let start = doc.nodes[id].start;
        let line_start = source[..start].iter().rposition(|unit| *unit == 10).map_or(0, |offset| offset + 1);
        if source[line_start..start].iter().any(|unit| !matches!(*unit, 9 | 13 | 32)) {
            return String::new();
        }
        let mut end = line_start;
        let mut lines = Vec::new();
        while end > 0 {
            let start = source[..end - 1].iter().rposition(|unit| *unit == 10).map_or(0, |offset| offset + 1);
            let line = String::from_utf16_lossy(&source[start..end]);
            let text = line.trim();
            if text.starts_with('#') { lines.push(text.to_owned()); }
            else if !text.is_empty() { break; }
            end = start;
        }
        lines.reverse();
        lines.join("\n")
    };
    fn build(
        id: usize,
        doc: &document::Document,
        quoted: &impl Fn(usize) -> Option<Quote>,
        line_comment: &dyn Fn(usize) -> Option<String>,
        head_comment: &dyn Fn(usize) -> String,
        anchors: &mut BTreeMap<String, (usize, Vec<JVal>, Option<Rc<Style>>)>,
        path: &mut Vec<JVal>,
    ) -> Option<Rc<Style>> {
        let node = &doc.nodes[id];
        let anchor = node
            .anchor
            .as_ref()
            .map(|name| String::from_utf16_lossy(name));
        if let Some(name) = &anchor {
            anchors.insert(name.clone(), (id, path.clone(), None));
        }
        let mut children = BTreeMap::new();
        let mut keys = Vec::new();
        match node.kind {
            Kind::Mapping => {
                let mut counts = BTreeMap::new();
                for pair in node.children.as_chunks::<2>().0 {
                    *counts.entry(&doc.nodes[pair[0]].text).or_insert(0usize) += 1;
                }
                for pair in node.children.as_chunks::<2>().0 {
                    let key = &doc.nodes[pair[0]];
                    let text = String::from_utf16_lossy(&key.text);
                    let value = super::yaml_document_value(pair[0], doc, &mut BTreeMap::new());
                    let mut key_style = build(pair[0], doc, quoted, &|_| None, head_comment, anchors, path);
                    if key.kind == Kind::Scalar && !key.quoted && key.block.is_none() && key.tag.is_none()
                        && super::yq_sequence::custom_numeric_tag(&text) == Some("!!int")
                        && let Some(style) = &mut key_style
                    {
                        let style = Rc::make_mut(style);
                        style.typed = Some(("!!int", text.clone()));
                        style.bytes = style.bytes.saturating_add(text.len());
                    }
                    if text == "<<" && !key.quoted && key.block.is_none() && key.tag.is_none()
                        && let Some(style) = &mut key_style
                    {
                        let style = Rc::make_mut(style);
                        style.custom_tag = Some("!!merge".into());
                        style.bytes = style.bytes.saturating_add("!!merge".len());
                    }
                    if !node.flow && (id != doc.root || !keys.is_empty()) && let Some(style) = &mut key_style {
                        let style = Rc::make_mut(style);
                        style.head_comment = head_comment(pair[0]);
                        style.bytes = style.bytes.saturating_add(style.head_comment.len());
                    }
                    keys.push(Key { value, style: key_style, value_style: None });
                    path.push(JVal::Str(text));
                    let value = build(pair[1], doc, quoted, line_comment, head_comment, anchors, path);
                    path.pop();
                    let key_quote = quoted(pair[0]);
                    let value = if key_quote.is_some() {
                        Style::new(
                            value.as_ref().and_then(|v| v.quote.get()),
                            key_quote,
                            value.as_ref().and_then(|v| v.alias.clone()),
                            value.as_ref().and_then(|v| v.anchor.clone()),
                            value.as_ref().is_some_and(|v| v.flow.get()),
                            value
                                .as_ref()
                                .map_or_else(BTreeMap::new, |v| v.children.clone()),
                            value.as_ref().and_then(|v| v.float.clone()),
                            value.as_ref().and_then(|v| v.null.clone()),
                            value.as_ref().is_some_and(|v| v.string_tagged.get()),
                            value.as_ref().and_then(|v| v.block.get()),
                            value.as_ref().and_then(|v| v.custom_tag.clone()),
                            value.as_ref().and_then(|v| v.typed.clone()),
                            value
                                .as_ref()
                                .map_or_else(Vec::new, |style| style.keys.clone()),
                            value.as_ref().and_then(|v| v.scalar_text.clone()),
                            value.as_ref().and_then(|v| v.line_comment.clone()),
                            value.as_ref().is_some_and(|style| style.tagged.get()),
                        )
                    } else {
                        value
                    };
                    if counts.get(&key.text).is_some_and(|count| *count > 1) {
                        keys.last_mut().unwrap().value_style = Some(value.clone());
                    }
                    if let Some(style) = value {
                        children.insert(String::from_utf16_lossy(&key.text), style);
                    }
                }
            }
            Kind::Sequence => {
                for (index, child) in node.children.iter().enumerate() {
                    path.push(JVal::Number(index as f64, None));
                    if let Some(style) = build(*child, doc, quoted, line_comment, head_comment, anchors, path) {
                        children.insert(index.to_string(), style);
                    }
                    path.pop();
                }
            }
            Kind::Alias => {
                let name = String::from_utf16_lossy(&node.text);
                let target = anchors.get(&name).and_then(|(_, _, style)| style.as_ref());
                return Style::new(
                    target.and_then(|style| style.quote.get()),
                    None,
                    Some(Alias {
                        name: name.clone(),
                        path: anchors
                            .get(&name)
                            .map_or_else(Vec::new, |(_, path, _)| path.clone()),
                        source: None,
                    }),
                    None,
                    target.is_some_and(|style| style.flow.get()),
                    target.map_or_else(BTreeMap::new, |style| style.children.clone()),
                    target.and_then(|style| style.float.clone()),
                    target.and_then(|style| style.null.clone()),
                    target.is_some_and(|style| style.string_tagged.get()),
                    target.and_then(|style| style.block.get()),
                    target.and_then(|style| style.custom_tag.clone()),
                    target.and_then(|style| style.typed.clone()),
                    target.map_or_else(Vec::new, |style| style.keys.clone()),
                    target.and_then(|style| style.scalar_text.clone()),
                    line_comment(id),
                    target.is_some_and(|style| style.tagged.get()),
                );
            }
            Kind::Scalar => {}
        }
        let float = node
            .tag
            .as_ref()
            .filter(|tag| {
                tag.iter()
                    .copied()
                    .eq("tag:yaml.org,2002:float".encode_utf16())
            })
            .map(|_| ScalarStyle {
                tagged: Cell::new(true),
                text: String::from_utf16_lossy(&node.text),
            });
        let text = String::from_utf16_lossy(&node.text);
        let null_tag = node.tag.as_ref().is_some_and(|tag| {
            tag.iter()
                .copied()
                .eq("tag:yaml.org,2002:null".encode_utf16())
        });
        let null = (node.kind == Kind::Scalar
            && (null_tag
                || !node.quoted
                    && node.block.is_none()
                    && node.tag.is_none()
                    && matches!(text.as_str(), "" | "~" | "null" | "Null" | "NULL")))
        .then_some(ScalarStyle {
            tagged: Cell::new(null_tag),
            text,
        });
        let style = Style::new(
            quoted(id),
            None,
            None,
            anchor.clone(),
            node.flow,
            children,
            float,
            null,
            node.tag.as_ref().is_some_and(|tag| {
                tag.iter()
                    .copied()
                    .eq("tag:yaml.org,2002:str".encode_utf16())
            }),
            node.block,
            node.tag
                .as_ref()
                .map(|tag| String::from_utf16_lossy(tag))
                .and_then(|tag| {
                    if tag == "tag:yaml.org,2002:merge" {
                        Some("!!merge".into())
                    } else {
                        (!tag.starts_with("tag:yaml.org,2002:")).then_some(tag)
                    }
                }),
            node.tag
                .as_ref()
                .and_then(|tag| {
                    ["int", "bool", "binary", "timestamp"].into_iter().find(|name| {
                        tag.iter()
                            .copied()
                            .eq(format!("tag:yaml.org,2002:{name}").encode_utf16())
                    })
                })
                .or_else(|| {
                    (node.kind == Kind::Scalar
                        && !node.quoted
                        && node.block.is_none()
                        && node.tag.is_none()
                        && super::yq_sequence::timestamp::is_timestamp(&String::from_utf16_lossy(
                            &node.text,
                        )))
                    .then_some("timestamp")
                })
                .map(|tag| {
                    (
                        match tag {
                            "int" => "!!int",
                            "bool" => "!!bool",
                            "binary" => "!!binary",
                            _ => "!!timestamp",
                        },
                        String::from_utf16_lossy(&node.text),
                    )
                }),
            keys,
            (node.kind == Kind::Scalar).then(|| String::from_utf16_lossy(&node.text).into()),
            line_comment(id),
            node.tag.is_some(),
        );
        if let Some(name) = anchor
            && let Some((owner, _, stored)) = anchors.get_mut(&name)
            && *owner == id
        {
            *stored = style.clone();
        }
        style
    }
    build(
        doc.root,
        &doc,
        &quoted,
        &line_comment,
        &head_comment,
        &mut BTreeMap::new(),
        &mut Vec::new(),
    )
}
