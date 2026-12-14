use crate::commands::archive::pdf_reader::Tokens;
use super::super::{
    Cursor,
    pdf_rewrite::{encode, set},
    pdf_string,
    pdf_update::encode_name,
};
use super::{Copy, Form, ObjectId, Value};
use std::collections::{BTreeMap, BTreeSet};

type ResourceNames = BTreeMap<Vec<u8>, BTreeMap<String, String>>;

fn appearance(
    value: Value<'_>,
    names: &ResourceNames,
    tokens: &mut Tokens,
) -> Option<Value<'static>> {
    let Value::String { bytes, hex } = value else {
        return Some(value.into_owned());
    };
    let mut cursor = Cursor(&bytes);
    let mut previous = Vec::new();
    let mut output = Vec::new();
    let mut copied = 0;
    while !cursor.0.is_empty() {
        cursor.skip();
        if cursor.0.is_empty() {
            break;
        }
        let start = bytes.len() - cursor.0.len();
        let token = cursor.value(0, tokens, false)?;
        let end = bytes.len() - cursor.0.len();
        let (category, index) = match token.word() {
            Some(b"Tf") => (b"Font".as_slice(), previous.len().checked_sub(2)),
            Some(b"gs") => (b"ExtGState".as_slice(), previous.len().checked_sub(1)),
            Some(b"cs" | b"CS") => (b"ColorSpace".as_slice(), previous.len().checked_sub(1)),
            Some(b"scn" | b"SCN") => (b"Pattern".as_slice(), previous.len().checked_sub(1)),
            _ => (b"".as_slice(), None),
        };
        if let Some((Value::Word(word), start, end)) = index.and_then(|i| previous.get(i))
            && let Some(name) = word.strip_prefix(b"/")
            && let Some(replacement) = names
                .get(category)
                .and_then(|map| map.get(&pdf_string::name(name)))
        {
            output.extend_from_slice(&bytes[copied..*start]);
            output.push(b'/');
            output.extend(encode_name(replacement));
            copied = *end;
        }
        if previous.len() == 4 {
            previous.remove(0);
        }
        previous.push((token, start, end));
    }
    output.extend_from_slice(&bytes[copied..]);
    Some(Value::String { bytes: output, hex })
}

impl<'a> Copy<'_, 'a> {
    pub(super) fn form_calculation_order(
        &mut self,
        catalog: &Value<'a>,
        pages: &[ObjectId],
    ) -> Option<()> {
        if self.output.form.is_none() {
            return Some(());
        }
        let Some(Value::Array(order)) = catalog
            .get(b"AcroForm")
            .and_then(|v| self.objects.resolve(v))
            .and_then(|form| form.get(b"CO").and_then(|v| self.objects.resolve(v)))
        else {
            return Some(());
        };
        // A cloned action or field sibling can reference an unselected field.
        // Admit only widgets on retained pages and their field ancestors.
        let mut active = BTreeSet::new();
        for &page in pages {
            if !self.ids.contains_key(&page) {
                continue;
            }
            let page = self.objects.page_dict(page, self.tree)?;
            let Some(Value::Array(annotations)) =
                page.get(b"Annots").and_then(|v| self.objects.resolve(v))
            else {
                continue;
            };
            for annotation in annotations {
                let Some(widget) = self.objects.resolve(&annotation) else {
                    continue;
                };
                if widget.get(b"Subtype").and_then(Value::word) != Some(b"/Widget") {
                    continue;
                }
                let mut node = annotation.reference()
                    .or_else(|| widget.get(b"Parent").and_then(Value::reference));
                let mut depth = 0;
                while let Some(id) = node {
                    if active.contains(&id) {
                        break;
                    }
                    if depth >= 128 {
                        return None;
                    }
                    depth += 1;
                    self.objects.tokens.reserve(std::mem::size_of::<ObjectId>() * 2)?;
                    active.insert(id);
                    let field = self.objects.resolve(&Value::Ref(id))?;
                    node = field.get(b"Parent").and_then(Value::reference);
                }
            }
        }
        // The primary clone map retains the first occurrence across reordered,
        // repeated and collated groups. Never clone new objects through /CO.
        let mut bytes = b"[ ".to_vec();
        for field in order {
            if let Some(number) = field.reference()
                .filter(|id| active.contains(id))
                .and_then(|id| self.ids.get(&id))
            {
                use std::io::Write;
                self.objects.tokens.reserve(32)?;
                write!(bytes, "{number} 0 R ").ok()?;
            }
        }
        bytes.push(b']');
        self.output.remaining = self.output.remaining.checked_sub(bytes.len())?;
        self.output.form.as_mut()?.defaults.push((b"CO", bytes));
        Some(())
    }

    pub(super) fn form_defaults(&mut self, source: &Value<'a>, fields: &[Value<'a>]) -> Option<()> {
        let Some(mut target) = self.output.form.take() else {
            return Some(());
        };
        let result = self.merge_form_defaults(source, fields, &mut target);
        self.output.form = Some(target);
        result
    }

    fn merge_form_defaults(
        &mut self,
        source: &Value<'a>,
        fields: &[Value<'a>],
        target: &mut Form,
    ) -> Option<()> {
        let old = target.defaults.iter().position(|(key, _)| *key == b"DR");
        let mut resources = if let Some(index) = old {
            let value = Cursor(&target.defaults[index].1)
                .value(0, &mut self.objects.tokens, true)?
                .into_owned();
            let Value::Dict(entries) = value else {
                return None;
            };
            entries
        } else {
            Vec::new()
        };
        let mut names = ResourceNames::new();
        if let Some(Value::Dict(categories)) =
            source.get(b"DR").and_then(|v| self.objects.resolve(v))
        {
            for (category, source_entries) in categories {
                let additions = self.objects.resolve(&source_entries)?;
                let existing = resources.iter().position(|(key, _)| *key == category);
                let Value::Dict(additions) = additions else {
                    if existing.is_none() {
                        let mut bytes = Vec::new();
                        self.value(&source_entries, &mut bytes, 0)?;
                        let value = Cursor(&bytes)
                            .value(0, &mut self.objects.tokens, true)?
                            .into_owned();
                        resources.push((category.into_owned().into(), value));
                    }
                    continue;
                };
                let mut merged = if let Some(index) = existing {
                    match resources[index].1.clone() {
                        Value::Dict(entries) => entries,
                        _ => Vec::new(),
                    }
                } else {
                    Vec::new()
                };
                let mut reserved: BTreeSet<Vec<u8>> = merged
                    .iter()
                    .chain(additions.iter())
                    .map(|(key, _)| key.to_vec())
                    .collect();
                let mut renamed = BTreeMap::new();
                for (key, value) in additions {
                    let mut bytes = Vec::new();
                    self.value(&value, &mut bytes, 0)?;
                    let value = Cursor(&bytes)
                        .value(0, &mut self.objects.tokens, true)?
                        .into_owned();
                    let collision = merged.iter().find(|(name, _)| *name == key);
                    let mut replacement = key.to_vec();
                    if collision.is_some_and(|(_, previous)| {
                        value.reference().is_none() || value.reference() != previous.reference()
                    }) {
                        let name = String::from_utf8_lossy(&key);
                        let mut suffix = 1;
                        while reserved.contains(format!("{name}_{suffix}").as_bytes()) {
                            suffix += 1;
                        }
                        let new = format!("{name}_{suffix}");
                        replacement = new.as_bytes().to_vec();
                        reserved.insert(replacement.clone());
                        renamed.insert(name.into_owned(), new);
                    }
                    if !merged.iter().any(|(name, _)| name.as_ref() == replacement) {
                        merged.push((replacement.into(), value));
                    }
                }
                names.insert(category.to_vec(), renamed);
                let value = Value::Dict(merged);
                if let Some(index) = existing {
                    resources[index].1 = value;
                } else {
                    resources.push((category.into_owned().into(), value));
                }
            }
        }
        if !resources.is_empty() {
            let mut bytes = Vec::new();
            encode(&Value::Dict(resources), &mut bytes).ok()?;
            let previous = old.map_or(0, |i| target.defaults[i].1.len());
            self.output.remaining = (self.output.remaining + previous).checked_sub(bytes.len())?;
            if let Some(index) = old {
                target.defaults[index].1 = bytes;
            } else {
                target.defaults.push((b"DR", bytes));
            }
        }
        let da = source.get(b"DA").and_then(|v| self.objects.resolve(v));
        if let Some(da) = da.as_ref()
            && !target.defaults.iter().any(|(key, _)| *key == b"DA")
        {
            let mut bytes = Vec::new();
            encode(
                &appearance(da.clone(), &names, &mut self.objects.tokens)?,
                &mut bytes,
            )
            .ok()?;
            self.output.remaining = self.output.remaining.checked_sub(bytes.len())?;
            target.defaults.push((b"DA", bytes));
        }
        let mut seen = BTreeSet::new();
        for field in fields {
            self.field_defaults(field, da.as_ref(), &names, &mut seen, 0)?;
        }
        Some(())
    }

    fn field_defaults(
        &mut self,
        node: &Value<'a>,
        default_da: Option<&Value<'a>>,
        names: &ResourceNames,
        seen: &mut BTreeSet<ObjectId>,
        depth: usize,
    ) -> Option<()> {
        if depth > 128 {
            return None;
        }
        let Some(id) = node.reference() else {
            return Some(());
        };
        if !seen.insert(id)
            || (self.output.pdftk_fields.is_some() && !self.selected_fields.contains_key(&id))
        {
            return Some(());
        }
        let Some(&number) = self.ids.get(&id) else {
            return Some(());
        };
        let source = self.objects.resolve(node)?;
        let mut names = names.clone();
        if let Some(Value::Dict(local)) = source.get(b"DR").and_then(|v| self.objects.resolve(v)) {
            for (category, entries) in local {
                if let Some(renamed) = names.get_mut(category.as_ref())
                    && let Some(Value::Dict(entries)) = self.objects.resolve(&entries)
                {
                    for (key, _) in entries {
                        renamed.remove(String::from_utf8_lossy(&key).as_ref());
                    }
                }
            }
        }
        let da = source
            .get(b"DA")
            .and_then(|v| self.objects.resolve(v))
            .or_else(|| default_da.cloned());
        if let Some(da) = da {
            let da = appearance(da, &names, &mut self.objects.tokens)?;
            self.output.edit_field(number, |entries| {
                set(entries, b"DA", da);
                Some(())
            })?;
        }
        if let Some(Value::Array(kids)) = source.get(b"Kids").and_then(|v| self.objects.resolve(v))
        {
            for kid in kids {
                self.field_defaults(&kid, None, &names, seen, depth + 1)?;
            }
        }
        Some(())
    }
}
