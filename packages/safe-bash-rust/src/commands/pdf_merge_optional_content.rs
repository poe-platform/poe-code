use super::super::{
    Cursor,
    pdf_rewrite::{encode, set},
};
use super::{Copy, Value};
use std::collections::BTreeSet;

impl<'a> Copy<'_, 'a> {
    fn optional_resolve(&mut self, value: &Value<'_>) -> Option<Value<'static>> {
        let mut value = value.clone().into_owned();
        for _ in 0..128 {
            let Value::Ref((number, 0)) = value else {
                return Some(value);
            };
            value = Cursor(self.output.bodies.get(number.checked_sub(1)?)?)
                .value(0, &mut self.objects.tokens, true)?
                .into_owned();
        }
        None
    }

    fn optional_array(&mut self, value: Option<&Value<'_>>) -> Option<Vec<Value<'static>>> {
        let Some(value) = value else {
            return Some(Vec::new());
        };
        let Value::Array(items) = self.optional_resolve(value)? else {
            return None;
        };
        Some(items)
    }

    fn optional_config(
        &mut self,
        node: Option<&Value<'_>>,
        groups: &[Value<'static>],
        alternate: bool,
    ) -> Option<Value<'static>> {
        let mut value = match node {
            Some(node) => self.optional_resolve(node)?,
            None => Value::Dict(Vec::new()),
        };
        let Value::Dict(entries) = &value else {
            return None;
        };
        // Usage applications and non-View intents have document-wide effects.
        // Refuse them rather than apply one input's policy to another's layers.
        if entries.iter().any(|(key, _)| {
            !matches!(
                key.as_ref(),
                b"Name"
                    | b"Creator"
                    | b"BaseState"
                    | b"ON"
                    | b"OFF"
                    | b"Intent"
                    | b"Order"
                    | b"ListMode"
                    | b"RBGroups"
                    | b"Locked"
            )
        }) {
            return None;
        }
        if let Some(intent) = value.get(b"Intent")
            && self.optional_resolve(intent)?.word() != Some(b"/View")
        {
            return None;
        }
        let base = match value.get(b"BaseState") {
            Some(node) => Some(self.optional_resolve(node)?),
            None => None,
        };
        let base = match &base {
            Some(value) => value.word()?,
            None => b"/ON",
        };
        if !matches!(base, b"/ON" | b"/OFF") && !(alternate && base == b"/Unchanged") {
            return None;
        }
        let ids: BTreeSet<_> = groups.iter().map(Value::reference).collect::<Option<_>>()?;
        let on: BTreeSet<_> = self
            .optional_array(value.get(b"ON"))?
            .iter()
            .map(Value::reference)
            .collect::<Option<_>>()?;
        let off: BTreeSet<_> = self
            .optional_array(value.get(b"OFF"))?
            .iter()
            .map(Value::reference)
            .collect::<Option<_>>()?;
        if !on.is_subset(&ids) || !off.is_subset(&ids) || !on.is_disjoint(&off) {
            return None;
        }
        for member in self.optional_array(value.get(b"Locked"))? {
            if !ids.contains(&member.reference()?) {
                return None;
            }
        }
        for radio in self.optional_array(value.get(b"RBGroups"))? {
            for member in self.optional_array(Some(&radio))? {
                if !ids.contains(&member.reference()?) {
                    return None;
                }
            }
        }
        let mut pending = self.optional_array(value.get(b"Order"))?;
        let mut seen = BTreeSet::new();
        while let Some(member) = pending.pop() {
            if let Some(id) = member.reference() {
                if ids.contains(&id) {
                    continue;
                }
                if !seen.insert(id) {
                    return None;
                }
            }
            match self.optional_resolve(&member)? {
                Value::Array(items) => pending.extend(items),
                Value::String { .. } => (),
                _ => return None,
            }
        }
        let enabled = groups
            .iter()
            .filter(|group| {
                on.contains(&group.reference().unwrap())
                    || (base == b"/ON" && !off.contains(&group.reference().unwrap()))
            })
            .cloned()
            .collect();
        let disabled = groups
            .iter()
            .filter(|group| {
                off.contains(&group.reference().unwrap())
                    || (base == b"/OFF" && !on.contains(&group.reference().unwrap()))
            })
            .cloned()
            .collect();
        let Value::Dict(entries) = &mut value else {
            return None;
        };
        set(entries, b"ON", Value::Array(enabled));
        set(entries, b"OFF", Value::Array(disabled));
        set(
            entries,
            b"BaseState",
            Value::Word(
                if alternate {
                    b"/Unchanged".as_slice()
                } else {
                    b"/ON"
                }
                .into(),
            ),
        );
        Some(value)
    }

    fn merge_optional(
        &mut self,
        previous: Value<'static>,
        incoming: Value<'static>,
    ) -> Option<Value<'static>> {
        let mut groups = Vec::new();
        let mut configs = Vec::new();
        let mut defaults = None;
        for props in [previous, incoming] {
            let Value::Dict(entries) = &props else {
                return None;
            };
            if entries
                .iter()
                .any(|(key, _)| !matches!(key.as_ref(), b"OCGs" | b"D" | b"Configs"))
            {
                return None;
            }
            let source_groups = self.optional_array(props.get(b"OCGs"))?;
            self.objects
                .tokens
                .reserve(source_groups.len().checked_mul(256)?.checked_add(1024)?)?;
            let mut ids = BTreeSet::new();
            for group in &source_groups {
                if !ids.insert(group.reference()?)
                    || self
                        .optional_resolve(group)?
                        .get(b"Type")
                        .and_then(Value::word)
                        != Some(b"/OCG")
                {
                    return None;
                }
            }
            let source_default = self.optional_config(props.get(b"D"), &source_groups, false)?;
            for config in self.optional_array(props.get(b"Configs"))? {
                configs.push(self.optional_config(Some(&config), &source_groups, true)?);
            }
            if let Some(Value::Dict(ref mut target)) = defaults {
                for key in [b"ON".as_slice(), b"OFF", b"Order", b"Locked", b"RBGroups"] {
                    let old = target
                        .iter()
                        .find(|(k, _)| k.as_ref() == key)
                        .map(|(_, v)| v);
                    let mut items = self.optional_array(old)?;
                    items.extend(self.optional_array(source_default.get(key))?);
                    if !items.is_empty() {
                        set(target, key, Value::Array(items));
                    }
                }
            } else {
                defaults = Some(source_default);
            }
            groups.extend(source_groups);
        }
        Some(Value::Dict(vec![
            (b"OCGs".as_slice().into(), Value::Array(groups)),
            (b"D".as_slice().into(), defaults?),
            (b"Configs".as_slice().into(), Value::Array(configs)),
        ]))
    }

    pub(super) fn optional_content(&mut self, node: &Value<'a>) -> Option<()> {
        // PDFtk's source map survives page occurrences; import its registry once.
        if self.output.pdftk_fields.is_some() && self.output.pdftk_shared_objects.contains_key(&(0, 0)) {
            return Some(());
        }
        let source = self.objects.resolve(node)?;
        let mut body = Vec::new();
        self.value(&source, &mut body, 0)?;
        if let Some(number) = self.output.optional_content {
            let previous = self.optional_resolve(&Value::Ref((number, 0)))?;
            let incoming = Cursor(&body)
                .value(0, &mut self.objects.tokens, true)?
                .into_owned();
            let merged = self.merge_optional(previous, incoming)?;
            body.clear();
            encode(&merged, &mut body).ok()?;
            self.output.remaining = (self.output.remaining + self.output.bodies[number - 1].len())
                .checked_sub(body.len())?;
            self.output.bodies[number - 1] = body;
        } else {
            let number = self.output.bodies.len() + 1;
            let entry = format!("/OCProperties {number} 0 R\n");
            self.output.remaining = self
                .output
                .remaining
                .checked_sub(body.len() + entry.len())?;
            self.output.bodies.push(body);
            self.output.bodies[0].extend_from_slice(entry.as_bytes());
            self.output.optional_content = Some(number);
        }
        if self.output.pdftk_fields.is_some() {
            self.output
                .pdftk_shared_objects
                .insert((0, 0), self.output.optional_content?);
        }
        Some(())
    }
}
