use super::{ObjectId, PageSource, Value, pdf_text_layout::Draw};
use std::collections::BTreeMap;

impl<'a> PageSource<'a> {
    pub(in crate::commands::archive) fn structure_report(
        &mut self,
        include_text: bool,
        limit: usize,
    ) -> Option<String> {
        let Some(root) = self.catalog.get(b"StructTreeRoot") else {
            return Some(String::new());
        };
        let (_, root) = self.objects.lookup_value(root)?;
        let roles = root
            .get(b"RoleMap")
            .and_then(|v| self.objects.lookup_value(v))
            .map(|(_, v)| v);
        let mut pending = root
            .get(b"K")
            .cloned()
            .map(|v| (v, None, 0usize, 0usize))
            .into_iter()
            .collect::<Vec<_>>();
        let mut pages = BTreeMap::new();
        let mut out = String::new();
        while let Some((node, inherited_page, indent, depth)) = pending.pop() {
            // Bound cyclic child graphs and repeated references with the reader's
            // existing token budget, without recursing on the native stack.
            if depth >= 100 {
                return None;
            }
            self.objects.tokens.consume(1)?;
            let (_, node) = self.objects.lookup_value(&node)?;
            if let Value::Array(children) = node {
                pending.extend(
                    children
                        .into_iter()
                        .rev()
                        .map(|v| (v, inherited_page, indent, depth + 1)),
                );
                continue;
            }
            let page = node
                .get(b"Pg")
                .and_then(Value::reference)
                .or(inherited_page);
            let mcid = if node.get(b"Type").and_then(Value::word) == Some(b"/MCR") {
                node.get(b"MCID")
                    .and_then(|v| self.objects.lookup_value(v))
                    .and_then(|(_, v)| v.number())
            } else {
                node.number()
            };
            self.objects.tokens.reserve(indent.saturating_mul(8).saturating_add(node.allocation_bytes()))?;
            let pad = "  ".repeat(indent);
            let line = if let Some(mcid) = mcid {
                if !include_text {
                    continue;
                }
                let Some(page) = page else {
                    continue;
                };
                if !mcid.is_finite() || mcid < 0. || mcid.fract() != 0. {
                    continue;
                }
                if let std::collections::btree_map::Entry::Vacant(entry) = pages.entry(page) {
                    entry.insert(self.structure_page_text(page)?);
                }
                let Some(text) = pages
                    .get(&page)?
                    .get(&(mcid as usize))
                    .filter(|text| !text.is_empty())
                else {
                    continue;
                };
                self.objects.tokens.reserve(text.len().saturating_mul(4))?;
                format!("{pad}\"{text}\"\n")
            } else if node.get(b"Type").and_then(Value::word) == Some(b"/OBJR") {
                let Some((number, generation)) = node.get(b"Obj").and_then(Value::reference) else {
                    continue;
                };
                format!("{pad}Object {number} {generation}\n")
            } else {
                let Some(role) = node
                    .get(b"S")
                    .and_then(|v| self.objects.lookup_value(v))
                    .map(|(_, v)| v)
                else {
                    continue;
                };
                let role = role.word()?.strip_prefix(b"/")?;
                let mapped = roles
                    .as_ref()
                    .and_then(|v| v.get(role))
                    .and_then(|v| self.objects.lookup_value(v))
                    .map(|(_, v)| v);
                let role = mapped
                    .as_ref()
                    .and_then(Value::word)
                    .and_then(|v| v.strip_prefix(b"/"))
                    .unwrap_or(role);
                let role = super::super::pdf_string::name(role);
                let category = match role.as_str() {
                    "P" | "H" | "H1" | "H2" | "H3" | "H4" | "H5" | "H6" | "L" | "LI" | "Lbl"
                    | "LBody" | "Table" => " (block)",
                    "Span" | "Quote" | "Note" | "Reference" | "BibEntry" | "Code" | "Link"
                    | "Annot" | "Ruby" | "Warichu" => " (inline)",
                    _ => "",
                };
                if let Some(children) = node.get(b"K") {
                    pending.push((children.clone(), page, indent + 1, depth + 1));
                }
                format!("{pad}{role}{category}\n")
            };
            if line.len() > limit.checked_sub(out.len())? {
                return None;
            }
            out.push_str(&line);
        }
        if self.objects.resource_error().is_some() { return None; }
        Some(out)
    }

    fn structure_page_text(&mut self, id: ObjectId) -> Option<BTreeMap<usize, String>> {
        let page = self.objects.page_dict(id, &self.tree)?;
        let mut text = BTreeMap::<usize, String>::new();
        let mut marked = Vec::<Option<usize>>::new();
        let mut forms = Vec::new();
        let mut floor = 0;
        let mut new_text = false;
        self.draw_page(&page, false, false, |event, objects| {
            match event {
                Draw::BeginForm(..) => {
                    forms.push((floor, marked.len()));
                    floor = marked.len();
                }
                Draw::EndForm => {
                    let (previous, start) = forms.pop()?;
                    marked.truncate(start);
                    floor = previous;
                }
                Draw::Operator(op @ (b"BDC" | b"BMC"), args, _) => {
                    if marked.len() >= 100 {
                        return None;
                    }
                    // MCIDs inside a Form belong to that stream, not the page.
                    // A Form invoked inside page marked content inherits its tag.
                    let mcid = if op == b"BDC" && forms.is_empty() {
                        args.get(1)
                            .and_then(|v| objects.lookup_value(&v.clone().into_owned()))
                            .and_then(|(_, v)| v.get(b"MCID").and_then(|v| objects.lookup_value(v)))
                            .and_then(|(_, v)| v.number())
                            .filter(|n| n.is_finite() && *n >= 0. && n.fract() == 0.)
                            .map(|n| n as usize)
                    } else {
                        None
                    };
                    marked.push(mcid.or_else(|| marked.last().copied().flatten()));
                }
                Draw::Operator(b"EMC", _, _) if marked.len() > floor => {
                    marked.pop();
                }
                Draw::Operator(b"BT", _, _) => new_text = true,
                Draw::Glyph {
                    code,
                    unicode,
                    program,
                    ..
                } => {
                    if let Some(mcid) = marked.last().copied().flatten() {
                        let decoded = if let Some(value) = unicode {
                            std::borrow::Cow::Borrowed(value)
                        } else if matches!(
                            program,
                            super::pdf_text_layout::Program::CidTrueType { .. }
                        ) {
                            return None;
                        } else {
                            std::borrow::Cow::Owned(super::super::text(&[u8::try_from(code).ok()?]))
                        };
                        if !decoded.is_empty() {
                            let entry = text.entry(mcid).or_default();
                            let separator = new_text && !entry.is_empty();
                            let bytes = decoded.len().checked_add(usize::from(separator))?;
                            objects.remaining_bytes = objects.remaining_bytes.checked_sub(bytes)?;
                            objects.tokens.reserve(bytes)?;
                            if separator {
                                entry.push(' ');
                            }
                            entry.push_str(&decoded);
                        }
                    }
                    new_text = false;
                }
                _ => {}
            }
            Some(())
        })?;
        Some(text)
    }
}
