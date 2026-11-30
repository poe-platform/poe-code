use super::{JVal, YqDocMeta, jq_parser};
use std::collections::{BTreeMap, BTreeSet};

/// Only reuse document paths when the filter keeps the input as its root.
pub(super) fn keeps_root(filter: &str) -> bool {
    if filter.trim() == "." {
        return true;
    }
    let Some(jq_parser::Binary::Pair(left, op, right)) = jq_parser::binary(filter, true) else {
        return false;
    };
    match op {
        "|" => keeps_root(left) && keeps_root(right),
        "=" | "=c" | "|=" | "+=" | "-=" | "*=" | "/=" | "%=" | "//=" => left.trim() != ".",
        _ => false,
    }
}

pub(super) fn collect(
    meta: &YqDocMeta,
    original: &JVal,
    value: &JVal,
    style: Option<&super::yq_style::Style>,
) -> BTreeMap<String, String> {
    fn visit(
        meta: &YqDocMeta,
        original: &JVal,
        value: &JVal,
        style: Option<&super::yq_style::Style>,
        path: &str,
        emitted: &mut BTreeSet<String>,
        references: &mut BTreeMap<String, String>,
    ) {
        if let Some(name) = meta.aliases.get(path)
            && style
                .and_then(|style| style.alias.as_ref())
                .is_some_and(|alias| &alias.name == name)
            && original == value
            && emitted.contains(name)
        {
            references.insert(path.into(), format!("*{name}"));
            return;
        }
        if let Some(name) = style.and_then(|style| style.anchor.as_ref()) {
            references.insert(path.into(), format!("&{name}"));
            emitted.insert(name.clone());
        }
        match (original, value) {
            (JVal::Object(old), JVal::Object(entries)) => {
                for (key, value) in entries {
                    if let Some((_, original)) = old.iter().find(|(name, _)| name == key) {
                        visit(
                            meta,
                            original,
                            value,
                            style
                                .and_then(|style| style.children.get(key))
                                .map(|style| &**style),
                            &format!("{path}.{key}"),
                            emitted,
                            references,
                        );
                    }
                }
            }
            (JVal::Array(old), JVal::Array(items)) => {
                for (index, (original, value)) in old.iter().zip(items).enumerate() {
                    visit(
                        meta,
                        original,
                        value,
                        style
                            .and_then(|style| style.children.get(&index.to_string()))
                            .map(|style| &**style),
                        &format!("{path}[{index}]"),
                        emitted,
                        references,
                    );
                }
            }
            _ => {}
        }
    }
    let mut references = BTreeMap::new();
    visit(
        meta,
        original,
        value,
        style,
        "",
        &mut BTreeSet::new(),
        &mut references,
    );
    references
}
