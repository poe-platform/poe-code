//! Quote provenance follows YAML nodes, including equal values with different styles.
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
    pub children: BTreeMap<String, Rc<Style>>,
    pub bytes: usize,
}

impl Style {
    pub fn new(
        quote: Option<Quote>,
        key_quote: Option<Quote>,
        children: BTreeMap<String, Rc<Style>>,
    ) -> Option<Rc<Self>> {
        if quote.is_none() && key_quote.is_none() && children.is_empty() {
            return None;
        }
        let bytes = children
            .iter()
            .fold(size_of::<Self>(), |bytes, (key, child)| {
                bytes
                    .saturating_add(key.len())
                    .saturating_add(2 * size_of::<(String, Rc<Style>)>())
                    .saturating_add(child.bytes)
            });
        Some(Rc::new(Self {
            quote,
            key_quote,
            children,
            bytes,
        }))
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
        styles[id] = Style::new(quoted(id), None, children);
    }
    styles[doc.root].take()
}
