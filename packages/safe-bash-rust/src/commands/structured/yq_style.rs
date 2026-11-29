//! YAML presentation follows nodes, including equal values with different styles.
use super::JVal;
use config_mutations_rust::yaml::document::{self, Kind};
use std::{cell::Cell, collections::BTreeMap, rc::Rc};

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Quote {
    Single,
    Double,
}

pub(super) struct Style {
    pub quote: Cell<Option<Quote>>,
    pub key_quote: Cell<Option<Quote>>,
    pub alias: Option<String>,
    pub anchor: Option<String>,
    pub flow: Cell<bool>,
    pub children: BTreeMap<String, Rc<Style>>,
    pub bytes: usize,
}

impl Style {
    pub fn new(
        quote: Option<Quote>,
        key_quote: Option<Quote>,
        alias: Option<String>,
        anchor: Option<String>,
        flow: bool,
        children: BTreeMap<String, Rc<Style>>,
    ) -> Option<Rc<Self>> {
        if quote.is_none()
            && key_quote.is_none()
            && alias.is_none()
            && anchor.is_none()
            && !flow
            && children.is_empty()
        {
            return None;
        }
        let bytes = children.iter().fold(
            size_of::<Self>()
                + alias.as_ref().map_or(0, String::len)
                + anchor.as_ref().map_or(0, String::len),
            |bytes, (key, child)| {
                bytes
                    .saturating_add(key.len())
                    .saturating_add(2 * size_of::<(String, Rc<Style>)>())
                    .saturating_add(child.bytes)
            },
        );
        Some(Rc::new(Self {
            quote: Cell::new(quote),
            key_quote: Cell::new(key_quote),
            alias,
            anchor,
            flow: Cell::new(flow),
            children,
            bytes,
        }))
    }

    pub fn exploded(&self) -> Option<Rc<Self>> {
        Self::new(
            self.quote.get(),
            self.key_quote.get(),
            None,
            None,
            self.flow.get(),
            self.children
                .iter()
                .filter_map(|(key, child)| child.exploded().map(|child| (key.clone(), child)))
                .collect(),
        )
    }

    pub fn clear(&self) {
        self.quote.set(None);
        self.flow.set(false);
        // Recursive style assignment visits aliases without following their targets.
        if self.alias.is_none() {
            for child in self.children.values() {
                child.key_quote.set(None);
                child.clear();
            }
        }
    }

    pub fn updated(self: &Rc<Self>, before: &JVal, after: &JVal) -> Option<Rc<Self>> {
        if before == after {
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
        let children = self
            .children
            .iter()
            .filter_map(|(key, style)| {
                let style = style.updated(child(before, key)?, child(after, key)?)?;
                Some((key.clone(), style))
            })
            .collect();
        // A replaced alias is now an ordinary value, even if its source node
        // survives elsewhere in the output tree.
        Self::new(
            self.quote.get(),
            self.key_quote.get(),
            None,
            self.anchor.clone(),
            self.flow.get(),
            children,
        )
    }
}

pub(super) fn parse(source: &str) -> Option<Rc<Style>> {
    let source: Vec<_> = source.encode_utf16().collect();
    let doc = document::scan(&source).ok()?;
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
    fn build(
        id: usize,
        doc: &document::Document,
        quoted: &impl Fn(usize) -> Option<Quote>,
        anchors: &mut BTreeMap<String, (usize, Option<Rc<Style>>)>,
    ) -> Option<Rc<Style>> {
        let node = &doc.nodes[id];
        let anchor = node
            .anchor
            .as_ref()
            .map(|name| String::from_utf16_lossy(name));
        if let Some(name) = &anchor {
            anchors.insert(name.clone(), (id, None));
        }
        let mut children = BTreeMap::new();
        match node.kind {
            Kind::Mapping => {
                for pair in node.children.chunks_exact(2) {
                    let key = &doc.nodes[pair[0]];
                    if key.kind != Kind::Scalar {
                        continue;
                    }
                    let value = build(pair[1], doc, quoted, anchors);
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
                        )
                    } else {
                        value
                    };
                    if let Some(style) = value {
                        children.insert(String::from_utf16_lossy(&key.text), style);
                    }
                }
            }
            Kind::Sequence => {
                for (index, child) in node.children.iter().enumerate() {
                    if let Some(style) = build(*child, doc, quoted, anchors) {
                        children.insert(index.to_string(), style);
                    }
                }
            }
            Kind::Alias => {
                let name = String::from_utf16_lossy(&node.text);
                let target = anchors.get(&name).and_then(|(_, style)| style.as_ref());
                return Style::new(
                    target.and_then(|style| style.quote.get()),
                    None,
                    Some(name.clone()),
                    None,
                    target.is_some_and(|style| style.flow.get()),
                    target.map_or_else(BTreeMap::new, |style| style.children.clone()),
                );
            }
            Kind::Scalar => {}
        }
        let style = Style::new(quoted(id), None, None, anchor.clone(), node.flow, children);
        if let Some(name) = anchor
            && let Some((owner, stored)) = anchors.get_mut(&name)
            && *owner == id
        {
            *stored = style.clone();
        }
        style
    }
    build(doc.root, &doc, &quoted, &mut BTreeMap::new())
}
