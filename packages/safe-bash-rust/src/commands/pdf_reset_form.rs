// ResetForm targets can be names or references. Indirect actions and Fields
// arrays may already be copied, so retarget both for fields owned by this occurrence.
use super::super::{Cursor, pdf_rewrite::set, pdf_string};
use super::{Copy, ObjectId, Value};
use std::collections::{BTreeMap, BTreeSet};

impl Copy<'_, '_> {
    fn copied_value(&mut self, value: &Value<'_>) -> Option<Value<'static>> {
        let mut value = value.clone().into_owned();
        for _ in 0..128 {
            let Some((number, _)) = value.reference() else {
                return Some(value);
            };
            value = Cursor(self.output.bodies.get(number.checked_sub(1)?)?)
                .value(0, &mut self.objects.tokens, true)?
                .into_owned();
        }
        None
    }

    pub(super) fn reset_form_targets(
        &mut self,
        pages: &[usize],
        fields: &[ObjectId],
        references: &BTreeMap<usize, usize>,
    ) -> Option<()> {
        let mut names = BTreeMap::new();
        for &id in fields {
            let mut source = Value::Ref(id);
            let mut copied = Value::Ref((*self.ids.get(&id)?, 0));
            let mut old = Vec::new();
            let mut new = Vec::new();
            for (node, parts, original) in [
                (&mut source, &mut old, true),
                (&mut copied, &mut new, false),
            ] {
                let mut done = false;
                for _ in 0..128 {
                    let dict = if original {
                        self.objects.resolve(node)?
                    } else {
                        self.copied_value(node)?
                    };
                    if let Some(name) = dict.get(b"T") {
                        let name = if original {
                            self.objects.resolve(name)?
                        } else {
                            self.copied_value(name)?
                        };
                        if let Value::String { bytes, .. } = name {
                            parts.push(pdf_string::decode(&bytes));
                        }
                    }
                    let Some(parent) = dict.get(b"Parent") else {
                        done = true;
                        break;
                    };
                    *node = parent.clone();
                }
                if !done {
                    return None;
                }
                parts.reverse();
            }
            if old != new && !old.is_empty() {
                let old = old.join(".");
                let new = new.join(".");
                self.objects
                    .tokens
                    .reserve(old.len().saturating_add(new.len()).saturating_add(128))?;
                names.insert(old, new);
            }
        }
        if names.is_empty() && references.is_empty() {
            return Some(());
        }
        let mut owners = fields
            .iter()
            .filter_map(|id| self.ids.get(id).copied())
            .collect::<BTreeSet<_>>();
        owners.extend(pages);
        for &page in pages {
            let dict = self.copied_value(&Value::Ref((page, 0)))?;
            let Some(Value::Array(mut annots)) =
                dict.get(b"Annots").and_then(|v| self.copied_value(v))
            else {
                continue;
            };
            let mut changed = false;
            for annot in &mut annots {
                if let Some((number, _)) = annot.reference() {
                    owners.insert(number);
                } else if let Some(replacement) =
                    self.reset_actions(annot, &names, references, &mut BTreeSet::new(), 0)?
                {
                    *annot = replacement;
                    changed = true;
                }
            }
            if changed {
                self.output.edit_field(page, |entries| {
                    set(entries, b"Annots", Value::Array(annots));
                    Some(())
                })?;
            }
        }
        for number in owners {
            let node = self.copied_value(&Value::Ref((number, 0)))?;
            if let Some(Value::Dict(replacement)) =
                self.reset_actions(&node, &names, references, &mut BTreeSet::new(), 0)?
            {
                self.output.edit_field(number, |entries| {
                    *entries = replacement;
                    Some(())
                })?;
            }
        }
        Some(())
    }

    // Changed indirect actions become inline in their owning annotation. The
    // first occurrence keeps the shared original action and its original targets.
    fn reset_actions(
        &mut self,
        node: &Value<'_>,
        names: &BTreeMap<String, String>,
        references: &BTreeMap<usize, usize>,
        active: &mut BTreeSet<ObjectId>,
        depth: usize,
    ) -> Option<Option<Value<'static>>> {
        if depth > 128 {
            return None;
        }
        self.objects.tokens.reserve(node.allocation_bytes())?;
        if let Some(id) = node.reference() {
            if !active.insert(id) {
                return Some(None);
            }
            let value = self.copied_value(node)?;
            let result = self.reset_actions(&value, names, references, active, depth + 1);
            active.remove(&id);
            return result;
        }
        let mut value = node.clone().into_owned();
        let mut changed = false;
        match &mut value {
            Value::Array(items) => {
                for item in items {
                    if let Some(replacement) =
                        self.reset_actions(item, names, references, active, depth + 1)?
                    {
                        *item = replacement;
                        changed = true;
                    }
                }
            }
            Value::Dict(entries) => {
                let reset = node
                    .get(b"S")
                    .and_then(|v| self.copied_value(v))
                    .is_some_and(|v| v.word() == Some(b"/ResetForm"));
                for (key, item) in entries {
                    if reset && key.as_ref() == b"Fields" {
                        if let Value::Array(mut targets) = self.copied_value(item)? {
                            let mut renamed = false;
                            for target in &mut targets {
                                if let Some((old, _)) = target.reference()
                                    && let Some(&new) = references.get(&old)
                                {
                                    *target = Value::Ref((new, 0));
                                    renamed = true;
                                } else if let Value::String { bytes, .. } =
                                    self.copied_value(target)?
                                    && let Some(name) = names.get(&pdf_string::decode(&bytes))
                                {
                                    *target = pdf_string::encode(name);
                                    renamed = true;
                                }
                            }
                            if renamed {
                                *item = Value::Array(targets);
                                changed = true;
                            }
                        }
                    } else if matches!(key.as_ref(), b"A" | b"Next") {
                        if let Some(replacement) =
                            self.reset_actions(item, names, references, active, depth + 1)?
                        {
                            *item = replacement;
                            changed = true;
                        }
                    } else if key.as_ref() == b"AA"
                        && let Value::Dict(mut events) = self.copied_value(item)?
                    {
                        let mut renamed = false;
                        for (_, action) in &mut events {
                            if let Some(replacement) =
                                self.reset_actions(action, names, references, active, depth + 1)?
                            {
                                *action = replacement;
                                renamed = true;
                            }
                        }
                        if renamed {
                            *item = Value::Dict(events);
                            changed = true;
                        }
                    }
                }
            }
            _ => (),
        }
        Some(changed.then_some(value))
    }
}
