use super::{Candidate, JVal, JqFault, JqScope};

impl Candidate {
    // Reading an alias can use its expanded value. Writes through it must follow
    // the original source, including array elements and newly inserted fields.
    pub(super) fn assignment_target(&self, vars: &JqScope<'_>) -> Result<Self, JqFault> {
        let mut source = self.source.clone();
        let mut path = Vec::new();
        while let Some(node) = source {
            let Some((parent, key)) = node.borrow().parent.clone() else {
                break;
            };
            vars.remaining_loop_iterations.set(
                vars.remaining_loop_iterations
                    .get()
                    .checked_sub(1)
                    .ok_or(JqFault::Limit("maxSteps"))?,
            );
            path.push(key);
            if path.len() > 256 {
                return Err(JqFault::Limit("maxDepth"));
            }
            let mut candidate = parent.borrow().candidate.clone();
            if candidate
                .style
                .as_ref()
                .is_some_and(|style| style.alias.is_some())
            {
                candidate.source = Some(parent);
                path.reverse();
                let selected = candidate.at_path(&path)?;
                return Ok(if self.key_node == Some(true) {
                    selected.mapping_key(selected.path.last().unwrap())
                } else {
                    selected
                });
            }
            source = Some(parent);
        }
        Ok(self.current())
    }

    pub(super) fn property(
        &self,
        name: &str,
        vars: &JqScope<'_>,
        depth: usize,
    ) -> Result<Option<Self>, JqFault> {
        if depth > 256 {
            return Err(JqFault::Limit("maxDepth"));
        }
        vars.check_stack()?;
        vars.remaining_loop_iterations.set(
            vars.remaining_loop_iterations
                .get()
                .checked_sub(1)
                .ok_or(JqFault::Limit("maxSteps"))?,
        );
        if self.style.as_ref().is_some_and(|s| s.alias.is_some()) {
            return self.alias_target()?.property(name, vars, depth + 1);
        }
        let JVal::Object(entries) = &*self.value else {
            return Ok(None);
        };
        let is_merge = |position: usize| {
            entries[position].0 == "<<"
                && self
                    .style
                    .as_ref()
                    .and_then(|s| s.keys.get(position))
                    .and_then(|key| key.style.as_ref())
                    .is_none_or(|s| {
                        s.custom_tag.as_deref() == Some("!!merge")
                            || (s.quote.get().is_none()
                                && s.custom_tag.is_none()
                                && !s.string_tagged.get())
                    })
        };
        let yq = vars.yq.unwrap();
        if yq.merge_spec
            && let Some(position) = entries
                .iter()
                .enumerate()
                .rposition(|(i, (key, _))| key == name && !is_merge(i))
        {
            return Ok(Some(self.entry(position)));
        }
        let mut found = None;
        for (position, (key, _)) in entries.iter().enumerate() {
            vars.remaining_loop_iterations.set(
                vars.remaining_loop_iterations
                    .get()
                    .checked_sub(1)
                    .ok_or(JqFault::Limit("maxSteps"))?,
            );
            if !is_merge(position) || name == "<<" {
                if key == name {
                    found = Some(self.entry(position));
                }
                continue;
            }
            if !yq.merge_spec {
                yq.merge_warning.set(true);
            }
            let source = self.entry(position);
            if matches!(&*source.value, JVal::Array(_)) {
                let source = source.alias_target()?.current();
                let JVal::Array(items) = &*source.value else {
                    unreachable!()
                };
                for (index, value) in items.iter().enumerate() {
                    if let Some(selected) = source
                        .selected(value.clone(), &index.to_string(), None)
                        .property(name, vars, depth + 1)?
                    {
                        found = Some(selected);
                        if yq.merge_spec {
                            return Ok(found);
                        }
                    }
                }
            } else if let Some(selected) = source.property(name, vars, depth + 1)? {
                found = Some(selected);
                if yq.merge_spec {
                    return Ok(found);
                }
            }
        }
        Ok(found)
    }
}
