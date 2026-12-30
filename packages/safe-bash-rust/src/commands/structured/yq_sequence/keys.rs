use super::{Candidate, JVal, JqFault, Source};
use crate::commands::structured::yq_style::{Key, Style};
use std::{
    cell::RefCell,
    collections::BTreeMap,
    rc::{Rc, Weak},
};

impl Candidate {
    pub(super) fn mapping_key(&self, key: &JVal) -> Self {
        let mut selected = Self {
            source: None,
            value: Rc::new(
                self.key
                    .as_ref()
                    .map_or_else(|| key.clone(), |key| key.value.clone()),
            ),
            key_node: Some(self.key_parsed),
            style: self
                .key
                .as_ref()
                .and_then(|key| key.style.clone())
                .or_else(|| {
                    Style::new(
                        self.key_quote.filter(|_| matches!(key, JVal::Str(_))),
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
                }),
            scalar_text: None,
            root: false,
            missing: false,
            ..self.clone()
        };
        if let Some((parent, index)) = self.source.as_ref().and_then(|s| s.borrow().parent.clone())
            && matches!(&*parent.borrow().candidate.value, JVal::Object(_))
            && let JVal::Number(position, _) = index
        {
            let mut node = parent.borrow_mut();
            let identity = (
                key.to_raw_string(true, false),
                Some(position as usize),
                true,
            );
            selected.source = Some(
                node.children
                    .get(&identity)
                    .and_then(Weak::upgrade)
                    .unwrap_or_else(|| {
                        let source = Rc::new(RefCell::new(Source {
                            candidate: selected.clone(),
                            parent: Some((parent.clone(), index)),
                            children: BTreeMap::new(),
                        }));
                        node.children.insert(identity, Rc::downgrade(&source));
                        source
                    }),
            );
        }
        selected
    }

    // A key occupies an entry position independently of its name and value.
    // In particular, renaming siblings to the same name must retain both entries.
    pub(super) fn assign_key(&self, index: &JVal, replacement: &Self) -> Result<Self, JqFault> {
        let (JVal::Object(entries), JVal::Number(index, _)) = (&*self.value, index) else {
            return Ok(self.clone());
        };
        let index = *index as usize;
        let name = replacement.value.to_raw_string(true, false);
        let mut values = entries.clone();
        values[index].0 = name;
        let mut keys = Vec::with_capacity(entries.len());
        let mut children = BTreeMap::new();
        for (position, (name, _)) in entries.iter().enumerate() {
            let value_style = self
                .style
                .as_ref()
                .and_then(|s| s.entry_style(name, position))
                .cloned();
            let mut key = self
                .style
                .as_ref()
                .and_then(|s| s.keys.get(position))
                .cloned()
                .unwrap_or_else(|| Key {
                    value: JVal::Str(name.clone()),
                    style: None,
                    value_style: None,
                });
            if position == index {
                key.value = (*replacement.value).clone();
                key.style = replacement.style.clone();
            }
            // Keep independent presentation even when the new name collides.
            key.value_style = Some(value_style.clone());
            if let Some(style) = value_style {
                children.insert(values[position].0.clone(), style);
            }
            keys.push(key);
        }
        let previous = self.style.as_deref();
        let mut style = Style::new(
            previous.and_then(|s| s.quote.get()),
            previous.and_then(|s| s.key_quote.get()),
            previous.and_then(|s| s.alias.clone()),
            previous.and_then(|s| s.anchor.clone()),
            previous.is_some_and(|s| s.flow.get()),
            children,
            None,
            None,
            false,
            None,
            previous.and_then(|s| s.custom_tag.clone()),
            None,
            keys,
            None,
            previous.and_then(|s| s.line_comment.clone()),
            previous.is_some_and(|s| s.tagged.get()),
        )
        .unwrap();
        if let Some(previous) = previous {
            let style = Rc::make_mut(&mut style);
            style.head_comment = previous.head_comment.clone();
            style.document_header = previous.document_header.clone();
            style.bytes = style
                .bytes
                .saturating_add(style.head_comment.len())
                .saturating_add(style.document_header.len());
        }
        Ok(Self {
            value: Rc::new(JVal::Object(values)),
            style: Some(style),
            scalar_text: None,
            ..self.clone()
        })
    }
}
