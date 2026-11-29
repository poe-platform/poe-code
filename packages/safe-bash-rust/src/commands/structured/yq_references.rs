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
        "=" | "|=" | "+=" | "-=" | "*=" | "/=" | "%=" | "//=" => left.trim() != ".",
        _ => false,
    }
}

pub(super) fn collect(meta: &YqDocMeta, original: &JVal, value: &JVal) -> BTreeMap<String, String> {
    fn visit(
        meta: &YqDocMeta,
        original: &JVal,
        value: &JVal,
        path: &str,
        emitted: &mut BTreeSet<String>,
        references: &mut BTreeMap<String, String>,
    ) {
        if let Some(name) = meta.aliases.get(path)
            && original == value
            && emitted.contains(name)
        {
            references.insert(path.into(), format!("*{name}"));
            return;
        }
        if let Some(name) = meta.anchors.get(path) {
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
        "",
        &mut BTreeSet::new(),
        &mut references,
    );
    references
}
