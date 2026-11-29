//! YAML presentation follows nodes, including equal values with different styles.
use super::JVal;
use config_mutations_rust::yaml::document::{self, Kind};
use std::{collections::BTreeMap, rc::Rc};

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Quote {
    Single,
    Double,
}

pub(super) struct Style {
    pub quote: Option<Quote>,
    pub key_quote: Option<Quote>,
    pub alias: Option<String>,
    pub children: BTreeMap<String, Rc<Style>>,
    pub bytes: usize,
}

impl Style {
    pub fn new(
        quote: Option<Quote>,
        key_quote: Option<Quote>,
        alias: Option<String>,
        children: BTreeMap<String, Rc<Style>>,
    ) -> Option<Rc<Self>> {
        if quote.is_none() && key_quote.is_none() && alias.is_none() && children.is_empty() {
            return None;
        }
        let bytes = children.iter().fold(
            size_of::<Self>() + alias.as_ref().map_or(0, String::len),
            |bytes, (key, child)| {
                bytes
                    .saturating_add(key.len())
                    .saturating_add(2 * size_of::<(String, Rc<Style>)>())
                    .saturating_add(child.bytes)
            },
        );
        Some(Rc::new(Self {
            quote,
            key_quote,
            alias,
            children,
            bytes,
        }))
    }

    pub fn unquoted(&self) -> Option<Rc<Self>> {
        Self::new(
            None,
            None,
            self.alias.clone(),
            self.children
                .iter()
                .filter_map(|(key, child)| child.unquoted().map(|child| (key.clone(), child)))
                .collect(),
        )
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
        Self::new(self.quote, self.key_quote, None, children)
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
    let mut styles: Vec<Option<Rc<Style>>> = vec![None; doc.nodes.len()];
    for (id, node) in doc.nodes.iter().enumerate().rev() {
        let mut children = BTreeMap::new();
        match node.kind {
            Kind::Mapping => {
                for pair in node.children.chunks_exact(2) {
                    let key = &doc.nodes[pair[0]];
                    if key.kind != Kind::Scalar {
                        continue;
                    }
                    let value: Option<Rc<Style>> = styles[pair[1]].take();
                    let key_quote = quoted(pair[0]);
                    let value = if key_quote.is_some() {
                        Style::new(
                            value.as_ref().and_then(|v| v.quote),
                            key_quote,
                            value.as_ref().and_then(|v| v.alias.clone()),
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
                    if let Some(style) = styles[*child].take() {
                        children.insert(index.to_string(), style);
                    }
                }
            }
            _ => {}
        }
        let alias = (node.kind == Kind::Alias).then(|| String::from_utf16_lossy(&node.text));
        styles[id] = Style::new(quoted(id), None, alias, children);
    }
    styles[doc.root].take()
}
