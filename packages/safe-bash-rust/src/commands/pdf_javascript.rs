use super::super::pdf_string;
use super::{ObjectId, Objects, PageSource, Value};
use std::collections::BTreeSet;

// Inspect action dictionaries only. Script contents are data, never executable.
struct JavaScript<'o, 'a, 'b> {
    objects: &'o mut Objects<'a>,
    budget: &'b crate::ExecutionBudget,
    output: Option<&'b mut String>,
    encoding: &'b str,
    remaining: usize,
    found: bool,
}

impl<'a> JavaScript<'_, 'a, '_> {
    fn resolve(&mut self, node: &Value<'a>) -> Option<Value<'a>> {
        self.budget.check_cancelled().ok()?;
        self.objects.tokens.consume(1)?;
        self.objects.tokens.reserve(node.allocation_bytes())?;
        Some(self.objects.lookup_value(node)?.1)
    }

    fn action(
        &mut self,
        node: Option<&Value<'a>>,
        label: &str,
        ancestors: &mut Vec<ObjectId>,
        depth: usize,
    ) -> Option<()> {
        let Some(node) = node else {
            return Some(());
        };
        // Match the existing command's action-chain recovery bound.
        if depth > 8 {
            return Some(());
        }
        let id = node.reference();
        if id.is_some_and(|id| ancestors.contains(&id)) {
            return Some(());
        }
        let node = self.resolve(node)?;
        if let Some(id) = id {
            ancestors.push(id);
        }
        if let Value::Array(items) = &node {
            for item in items {
                self.action(Some(item), label, ancestors, depth + 1)?;
            }
        } else {
            let kind = match node.get(b"S") {
                Some(v) => Some(self.resolve(v)?),
                None => None,
            };
            if kind.as_ref().and_then(Value::word) == Some(b"/JavaScript")
                && let Some(script) = node.get(b"JS")
            {
                self.objects.tokens.reserve(script.allocation_bytes())?;
                let (owner, script, stream) = self.objects.lookup_object(script)?;
                let bytes = if stream.is_some() {
                    Some(self.objects.decoded_stream(owner?)?)
                } else if let Value::String { bytes, .. } = script {
                    Some(std::borrow::Cow::Owned(bytes))
                } else {
                    None
                };
                if let Some(bytes) = bytes {
                    self.found = true;
                    if let Some(output) = self.output.as_mut() {
                        // Admit decoding, output growth, byte transport and the returned copy.
                        self.objects.tokens.reserve(
                            bytes
                                .len()
                                .saturating_add(label.len())
                                .saturating_add(4)
                                .saturating_mul(32),
                        )?;
                        let text = super::super::super::pdf_output_encoding::encode(
                            &pdf_string::decode(&bytes),
                            self.encoding,
                        );
                        self.remaining = self
                            .remaining
                            .checked_sub(label.len().checked_add(text.len())?.checked_add(4)?)?;
                        output.push_str(label);
                        output.push_str(":\n");
                        output.push_str(&crate::vfs::bytes_to_stream_string(&text));
                        output.push_str("\n\n");
                    }
                }
            }
            self.action(node.get(b"Next"), label, ancestors, depth + 1)?;
        }
        if id.is_some() {
            ancestors.pop();
        }
        Some(())
    }

    fn additional(
        &mut self,
        node: Option<&Value<'a>>,
        labels: &[(&[u8], &str)],
        prefix: &str,
    ) -> Option<()> {
        let Some(node) = node else {
            return Some(());
        };
        let node = self.resolve(node)?;
        for (key, label) in labels {
            self.action(
                node.get(key),
                &format!("{prefix}{label}"),
                &mut Vec::new(),
                0,
            )?;
        }
        Some(())
    }

    fn names(
        &mut self,
        node: &Value<'a>,
        seen: &mut BTreeSet<ObjectId>,
        depth: usize,
    ) -> Option<()> {
        if depth >= 100 {
            return None;
        }
        self.objects.tokens.reserve(64)?;
        if node.reference().is_some_and(|id| !seen.insert(id)) {
            return Some(());
        }
        let node = self.resolve(node)?;
        if let Some(names) = node.get(b"Names")
            && let Value::Array(names) = self.resolve(names)?
        {
            for (index, pair) in names.as_chunks::<2>().0.iter().enumerate() {
                let key = self.resolve(&pair[0])?;
                self.objects.tokens.reserve(key.allocation_bytes())?;
                let name = match key {
                    Value::String { bytes, .. } => pdf_string::decode(&bytes),
                    Value::Word(bytes) if bytes.starts_with(b"/") => pdf_string::name(&bytes[1..]),
                    _ => format!("Script{index}"),
                };
                self.action(
                    Some(&pair[1]),
                    &format!("Name Dictionary \"{name}\""),
                    &mut Vec::new(),
                    0,
                )?;
            }
        }
        if let Some(kids) = node.get(b"Kids")
            && let Value::Array(kids) = self.resolve(kids)?
        {
            for kid in kids {
                self.names(&kid, seen, depth + 1)?;
            }
        }
        Some(())
    }

    fn field(
        &mut self,
        node: &Value<'a>,
        seen: &mut BTreeSet<ObjectId>,
        depth: usize,
    ) -> Option<()> {
        if depth >= 100 {
            return None;
        }
        self.objects.tokens.reserve(64)?;
        if node.reference().is_some_and(|id| !seen.insert(id)) {
            return Some(());
        }
        let node = self.resolve(node)?;
        self.action(node.get(b"A"), "Field Activated", &mut Vec::new(), 0)?;
        self.additional(
            node.get(b"AA"),
            &[
                (b"K", "Field Modified"),
                (b"F", "Format Field"),
                (b"V", "Validate Field"),
                (b"C", "Calculate Field"),
            ],
            "",
        )?;
        if let Some(kids) = node.get(b"Kids")
            && let Value::Array(kids) = self.resolve(kids)?
        {
            for kid in kids {
                self.field(&kid, seen, depth + 1)?;
            }
        }
        Some(())
    }
}

impl PageSource<'_> {
    pub(in crate::commands::archive) fn javascript(
        &mut self,
        first: usize,
        last: usize,
        output: Option<&mut String>,
        encoding: &str,
        budget: &crate::ExecutionBudget,
    ) -> Option<bool> {
        self.objects.tokens.reserve(4096)?;
        let mut scan = JavaScript {
            objects: &mut self.objects,
            budget,
            output,
            encoding,
            remaining: budget.remaining_output_bytes(),
            found: false,
        };
        if let Some(names) = self.catalog.get(b"Names") {
            let names = scan.resolve(names)?;
            if let Some(tree) = names.get(b"JavaScript") {
                scan.names(tree, &mut BTreeSet::new(), 0)?;
            }
        }
        scan.action(
            self.catalog.get(b"OpenAction"),
            "Open Document Action",
            &mut Vec::new(),
            0,
        )?;
        scan.additional(
            self.catalog.get(b"AA"),
            &[
                (b"WC", "Before Close Document"),
                (b"WS", "Before Save Document"),
                (b"DS", "After Save Document"),
                (b"WP", "Before Print Document"),
                (b"DP", "After Print Document"),
            ],
            "",
        )?;
        if let Some(form) = self.catalog.get(b"AcroForm") {
            let form = scan.resolve(form)?;
            if let Some(fields) = form.get(b"Fields")
                && let Value::Array(fields) = scan.resolve(fields)?
            {
                let mut seen = BTreeSet::new();
                for field in fields {
                    scan.field(&field, &mut seen, 0)?;
                }
            }
        }
        for id in self.pages.iter().take(last).skip(first.saturating_sub(1)) {
            let page = scan.resolve(&Value::Ref(*id))?;
            scan.additional(
                page.get(b"AA"),
                &[(b"O", "Page Open"), (b"C", "Page Close")],
                "",
            )?;
            if let Some(annots) = page.get(b"Annots")
                && let Value::Array(annots) = scan.resolve(annots)?
            {
                for annot in annots {
                    let annot = scan.resolve(&annot)?;
                    let Some(kind) = annot.get(b"Subtype") else {
                        continue;
                    };
                    let kind = scan.resolve(kind)?;
                    let prefix = match kind.word() {
                        Some(b"/Link") => "Link Annotation ",
                        Some(b"/Screen") => "Screen Annotation ",
                        Some(b"/Widget") => "Widget Annotation ",
                        _ => continue,
                    };
                    scan.action(
                        annot.get(b"A"),
                        &format!("{prefix}Activated"),
                        &mut Vec::new(),
                        0,
                    )?;
                    if kind.word() != Some(b"/Link") {
                        scan.additional(
                            annot.get(b"AA"),
                            &[
                                (b"E", "Cursor Enter"),
                                (b"X", "Cursor Leave"),
                                (b"D", "Mouse Pressed"),
                                (b"U", "Mouse Released"),
                                (b"Fo", "Focus In"),
                                (b"Bl", "Focus Out"),
                                (b"PO", "Page Open"),
                                (b"PC", "Page Close"),
                                (b"PV", "Page Visible"),
                                (b"PI", "Page Invisible"),
                            ],
                            prefix,
                        )?;
                    }
                }
            }
        }
        if scan.objects.resource_error().is_some() {
            return None;
        }
        Some(scan.found)
    }
}
