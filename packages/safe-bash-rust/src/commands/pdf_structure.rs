use super::super::{pdf_rewrite, pdf_string};
use super::{ObjectId, PageSource, Value, pdf_text_layout::Draw};
use std::{collections::BTreeMap, fmt::Write};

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
        let mut streams = BTreeMap::new();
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
            self.objects.tokens.reserve(
                indent
                    .saturating_mul(8)
                    .saturating_add(node.allocation_bytes()),
            )?;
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
                let stream = node.get(b"Stm").and_then(Value::reference);
                if let std::collections::btree_map::Entry::Vacant(entry) =
                    streams.entry((page, stream))
                {
                    entry.insert(self.structure_content_text(page, stream)?);
                }
                let Some(text) = streams.get(&(page, stream))?.get(&(mcid as usize)) else {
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
                let remaining = limit.checked_sub(out.len())?;
                let mut line = format!("{pad}{role}");
                for (key, open, close) in [(b"ID".as_slice(), " <", ">"), (b"T", " \"", "\"")] {
                    if let Some(value) = node.get(key) {
                        let (_, value) = self.objects.lookup_value(value)?;
                        if let Value::String { bytes, .. } = value {
                            self.objects.tokens.reserve(bytes.len().saturating_mul(4))?;
                            write!(line, "{open}{}{close}", pdf_string::decode(&bytes)).ok()?;
                        }
                    }
                }
                if let Some(revision) = node
                    .get(b"R")
                    .and_then(|v| self.objects.lookup_value(v))
                    .and_then(|(_, v)| v.number())
                    .filter(|v| v.is_finite() && *v > 0. && v.fract() == 0.)
                {
                    write!(line, " r{revision}").ok()?;
                }
                line.push_str(category);
                let header = line.len();
                line.push('\n');
                if let Some(attributes) = node.get(b"A") {
                    let (_, attributes) = self.objects.lookup_value(attributes)?;
                    let dictionaries = match &attributes {
                        Value::Array(items) => items.as_slice(),
                        _ => std::slice::from_ref(&attributes),
                    };
                    for dictionary in dictionaries {
                        self.objects.tokens.consume(1)?;
                        let (_, dictionary) = self.objects.lookup_value(dictionary)?;
                        let Value::Dict(entries) = dictionary else {
                            continue;
                        };
                        for (key, value) in entries {
                            if key == b"O".as_slice() {
                                continue;
                            }
                            let (_, value) = self.objects.lookup_value(&value)?;
                            self.objects
                                .tokens
                                .reserve(pad.len().saturating_add(key.len().saturating_mul(4)))?;
                            write!(line, "{pad}   /{} ", pdf_string::name(&key)).ok()?;
                            self.structure_attribute(&value, &mut line, remaining, 0)?;
                            line.push('\n');
                        }
                    }
                }
                if line.len() > header + 1 {
                    line.insert(header, ':');
                }
                line
            };
            if line.len() > limit.checked_sub(out.len())? {
                return None;
            }
            out.push_str(&line);
        }
        if self.objects.resource_error().is_some() {
            return None;
        }
        Some(out)
    }

    fn structure_attribute(
        &mut self,
        value: &Value<'_>,
        out: &mut String,
        limit: usize,
        depth: usize,
    ) -> Option<()> {
        if depth >= 100 || out.len() > limit {
            return None;
        }
        self.objects.tokens.consume(1)?;
        match value {
            Value::String { bytes, .. } => {
                self.objects.tokens.reserve(bytes.len().saturating_mul(4))?;
                write!(out, "({})", pdf_string::decode(bytes)).ok()?;
            }
            Value::Word(word) => {
                self.objects.tokens.reserve(word.len().saturating_mul(4))?;
                if let Some(name) = word.strip_prefix(b"/") {
                    write!(out, "/{}", pdf_string::name(name)).ok()?;
                } else {
                    let word = std::str::from_utf8(word).ok()?;
                    if let Ok(integer) = word.parse::<i64>() {
                        write!(out, "{integer}").ok()?;
                    } else if let Some(number) = value.number() {
                        // Poppler prints real attributes with %g's six significant digits.
                        let formatted = safe_bash_command_printf::format_float(
                            &number.to_string(),
                            'g',
                            Some(6),
                            "",
                            0,
                            &Default::default(),
                        )
                        .ok()?;
                        out.push_str(&formatted.text);
                    } else {
                        out.push_str(word);
                    }
                }
            }
            Value::Ref((number, generation)) => {
                write!(out, "{number} {generation} R").ok()?;
            }
            Value::Array(items) => {
                out.push('[');
                for (index, item) in items.iter().enumerate() {
                    if index > 0 {
                        out.push(' ');
                    }
                    self.structure_attribute(item, out, limit, depth + 1)?;
                }
                out.push(']');
            }
            Value::Dict(entries) => {
                out.push_str("<<");
                for (key, value) in entries {
                    self.objects.tokens.reserve(key.len().saturating_mul(4))?;
                    write!(out, " /{} ", pdf_string::name(key)).ok()?;
                    self.structure_attribute(value, out, limit, depth + 1)?;
                }
                out.push_str(" >>");
            }
        }
        (out.len() <= limit).then_some(())
    }

    fn structure_content_text(
        &mut self,
        id: ObjectId,
        stream: Option<ObjectId>,
    ) -> Option<BTreeMap<usize, String>> {
        let mut page = self.objects.page_dict(id, &self.tree)?;
        if let Some(stream) = stream {
            let (dict, _) = self.objects.object(stream)?;
            let Value::Dict(entries) = &mut page else {
                return None;
            };
            self.objects.tokens.reserve(256)?;
            pdf_rewrite::set(entries, b"Contents", Value::Ref(stream));
            if let Some(resources) = dict.get(b"Resources") {
                self.objects.tokens.reserve(resources.allocation_bytes())?;
                pdf_rewrite::set(entries, b"Resources", resources.clone());
            }
        }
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
                    // Nested Forms own their MCIDs separately from the selected
                    // stream, but can inherit its enclosing marked-content tag.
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
                    // A valid marked-content sequence can paint no glyphs. Keep
                    // its presence distinct from an MCID absent from the page.
                    if let Some(mcid) = mcid
                        && let std::collections::btree_map::Entry::Vacant(entry) = text.entry(mcid)
                    {
                        objects.tokens.consume(1)?;
                        entry.insert(String::new());
                    }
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
                    text_bounds,
                    ..
                } => {
                    if let Some(mcid) = marked.last().copied().flatten() {
                        text_bounds?;
                        let decoded = if let Some(value) = unicode {
                            std::borrow::Cow::Borrowed(value)
                        } else if matches!(
                            program,
                            super::pdf_text_layout::Program::CidTrueType { .. }
                                | super::pdf_text_layout::Program::Unsupported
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
