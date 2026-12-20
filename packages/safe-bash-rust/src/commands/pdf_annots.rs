use super::super::pdf_string;
use super::{PageSource, Value};
use crate::commands::archive::encode_pdftk_text;
use std::collections::BTreeSet;

impl<'a> PageSource<'a> {
    pub(in crate::commands::archive) fn page_links(
        &mut self,
        page: usize,
        limit: usize,
        convert_pdf_links: bool,
    ) -> Option<Vec<([f64; 4], String, Option<usize>)>> {
        let obj = &mut self.objects;
        let dict = obj.page_dict(*self.pages.get(page.checked_sub(1)?)?, &self.tree)?;
        let mut links = Vec::new();
        let Some(Value::Array(items)) = dict.get(b"Annots").and_then(|v| obj.resolve(v)) else {
            return Some(links);
        };
        let mut targets = None;
        let mut left = limit;
        for item in items {
            let Some((_, d)) = obj.lookup_value(&item) else {
                continue;
            };
            let Some(Value::Array(coords)) = d.get(b"Rect").and_then(|v| obj.resolve(v)) else {
                continue;
            };
            if coords.len() < 4 {
                continue;
            }
            let rect = std::array::from_fn(|i| {
                obj.resolve(&coords[i])
                    .and_then(|v| v.number())
                    .unwrap_or(0.)
            });
            let action = d
                .get(b"A")
                .and_then(|v| obj.lookup_value(v))
                .map(|(_, v)| v);
            let mut uri = action
                .as_ref()
                .and_then(|a| a.get(b"URI"))
                .and_then(|v| obj.resolve(v))
                .and_then(|v| match v {
                    Value::String { bytes, .. } => Some(pdf_string::decode(&bytes)),
                    _ => None,
                })
                .unwrap_or_default();
            let mut destination_page = None;
            if uri.is_empty()
                && let Some(action) = action.as_ref().filter(|a| a.get(b"S").and_then(|v| obj.resolve(v)).is_some_and(|v| v.word() == Some(b"/GoToR")))
            {
                let file = action.get(b"F").and_then(|v| obj.resolve(v));
                let file = match file {
                    Some(spec @ Value::Dict(_)) => [b"UF".as_slice(), b"F", b"Unix"].into_iter()
                        .filter_map(|key| spec.get(key).and_then(|v| obj.resolve(v)))
                        .find(|v| matches!(v, Value::String { .. })),
                    value => value,
                };
                if let Some(Value::String { bytes, .. }) = file {
                    let dest = action.get(b"D").and_then(|v| obj.resolve(v));
                    let mut remote_page = None;
                    let valid = match dest {
                        Some(Value::String { .. }) => true,
                        Some(ref name) if name.word().is_some_and(|v| v.starts_with(b"/")) => true,
                        Some(Value::Array(items)) if items.len() >= 2 => {
                            let mode = obj.resolve(&items[1]);
                            let minimum = match mode.as_ref().and_then(Value::word) {
                                Some(b"/XYZ" | b"/Fit" | b"/FitH" | b"/FitB") => Some(2),
                                Some(b"/FitV" | b"/FitBH" | b"/FitBV") => Some(3),
                                Some(b"/FitR") => Some(6),
                                _ => None,
                            };
                            remote_page = match &items[0] {
                                Value::Ref(_) => Some(1.),
                                value => value.number().filter(|n| n.fract() == 0.).map(|n| n + 1.),
                            };
                            minimum.is_some_and(|n| items.len() >= n) && remote_page.is_some()
                                && (mode.as_ref().and_then(Value::word) != Some(b"/XYZ") || items.iter().skip(2).take(3).all(|v| {
                                    obj.resolve(v).is_some_and(|v| v.number().is_some() || v.word() == Some(b"null"))
                                }))
                        }
                        _ => false,
                    };
                    if valid {
                        uri = pdf_string::decode(&bytes);
                        if convert_pdf_links && let Some(page) = remote_page {
                            if uri.ends_with(".pdf") || uri.ends_with(".PDF") {
                                uri.truncate(uri.len() - 4);
                                uri.push_str(".html");
                            }
                            uri.push_str(&format!("#{page}"));
                        }
                    }
                }
            }
            if uri.is_empty() {
                let action_dest = action
                    .as_ref()
                    .filter(|a| {
                        a.get(b"S")
                            .and_then(|v| obj.resolve(v))
                            .is_none_or(|s| s.word() == Some(b"/GoTo"))
                    })
                    .and_then(|a| a.get(b"D"));
                let direct = d.get(b"Dest");
                if action_dest.is_none() && direct.is_none() {
                    continue;
                }
                if targets.is_none() {
                    targets = Some((
                        obj.named_destinations(&self.catalog)?,
                        self.pages
                            .iter()
                            .enumerate()
                            .rev()
                            .map(|(i, id)| (id.0, i))
                            .collect(),
                    ));
                }
                let (named, indices) = targets.as_ref()?;
                let Some(target) = [action_dest, direct]
                    .into_iter()
                    .find_map(|v| obj.destination_index(v, named, indices, self.pages.len()))
                else {
                    continue;
                };
                destination_page = Some(target + 1);
                uri = format!("#page{}", target + 1);
            }
            left = left.checked_sub(uri.len() + std::mem::size_of::<([f64; 4], String, Option<usize>)>())?;
            links.push((rect, uri, destination_page));
        }
        Some(links)
    }

    pub(in crate::commands::archive) fn write_urls(
        &mut self,
        first: usize,
        last: usize,
        out: &mut String,
        limit: usize,
    ) -> Option<()> {
        use std::fmt::Write;
        let obj = &mut self.objects;
        let base = self.catalog.get(b"URI").and_then(|v| obj.resolve(v))
            .and_then(|v| v.get(b"Base").and_then(|v| obj.resolve(v)))
            .and_then(|v| match v { Value::String { bytes, .. } => Some(bytes), _ => None });
        for page in first..=last {
            let dict = obj.page_dict(*self.pages.get(page - 1)?, &self.tree)?;
            let Some(Value::Array(items)) = dict.get(b"Annots").and_then(|v| obj.resolve(v)) else {
                continue;
            };
            for item in items {
                let mut stack = Vec::new();
                if let Some((_, d)) = obj.lookup_value(&item) {
                    stack.extend(d.get(b"A").cloned());
                }
                let mut seen = BTreeSet::new();
                while let Some(node) = stack.pop() {
                    let Some((owner, action)) = obj.lookup_value(&node) else {
                        continue;
                    };
                    if owner.is_some_and(|id| !seen.insert(id)) {
                        continue;
                    };
                    if let Some(Value::String { bytes, .. }) =
                        action.get(b"URI").and_then(|v| obj.resolve(v))
                    {
                        let base = base.as_deref().filter(|_| bytes.iter().find(|&&b| b == b'/' || b == b':') != Some(&b':'));
                        obj.tokens.reserve(bytes.len().saturating_add(base.map_or(0, <[u8]>::len)).saturating_add(64).saturating_mul(8))?;
                        let uri = if let Some(base) = base {
                            // Keep URI octets intact; Poppler appends rather than normalizing paths.
                            let mut uri = crate::vfs::bytes_to_stream_string(base);
                            if !base.is_empty() && !matches!(base.last(), Some(b'/' | b'?')) {
                                uri.push('/');
                            }
                            uri.push_str(&crate::vfs::bytes_to_stream_string(bytes.strip_prefix(b"/").unwrap_or(&bytes)));
                            uri
                        } else {
                            crate::vfs::bytes_to_stream_string(&bytes)
                        };
                        if uri.len() > limit.saturating_sub(out.len()) {
                            return None;
                        }
                        writeln!(out, "{page:4}  Annotation    {uri}").ok()?;
                        if out.len() > limit {
                            return None;
                        }
                    }
                    if let Some(next) = action.get(b"Next") {
                        if let Some(Value::Array(items)) = obj.resolve(next) {
                            stack.extend(items.into_iter().rev());
                        } else {
                            stack.push(next.clone());
                        }
                    }
                }
            }
        }
        if obj.resource_error().is_some() { return None; }
        Some(())
    }

    pub(in crate::commands::archive) fn annotation_report(
        &mut self,
        utf8: bool,
        limit: usize,
        out: &mut String,
    ) -> Result<(), &'static str> {
        const INVALID: &str = "invalid PDF annotations";
        let mut line = |key: &str, val: &str, escaped: bool| -> Result<(), &'static str> {
            let text;
            let val = if escaped && !utf8 {
                text = encode_pdftk_text(val, false);
                &text
            } else {
                val
            };
            if key.len() + val.len() + 1 > limit.saturating_sub(out.len()) {
                return Err("PDF output byte limit exceeded");
            }
            out.push_str(key);
            out.push_str(val);
            out.push('\n');
            Ok(())
        };
        for (i, id) in self.pages.iter().enumerate() {
            let obj = &mut self.objects;
            let page = obj.page_dict(*id, &self.tree).ok_or(INVALID)?;
            let Some(Value::Array(annots)) = page.get(b"Annots").and_then(|v| obj.resolve(v))
            else { continue; };
            for annotation in annots {
                let Some(dict @ Value::Dict(_)) = obj.resolve(&annotation) else { continue; };
                let subtype = dict.get(b"Subtype").and_then(|v| obj.resolve(v));
                let subtype = subtype.as_ref().and_then(Value::word)
                    .and_then(|word| word.strip_prefix(b"/"))
                    .map(pdf_string::name).unwrap_or_else(|| "Annot".into());
                line("---", "", false)?;
                line("AnnotSubtype: ", &subtype, false)?;
                let rect = match dict.get(b"Rect").and_then(|v| obj.resolve(v)) {
                    Some(Value::Array(values)) => values.iter().take(4).map(|value| {
                        let number = obj.resolve(value).and_then(|value| value.number()).unwrap_or(0.);
                        if number.fract() == 0. { format!("{number:.1}") } else { number.to_string() }
                    }).collect::<Vec<_>>().join(" "),
                    _ => "0.0 0.0 0.0 0.0".into(),
                };
                line("AnnotRect: ", &rect, false)?;
                line("AnnotPageNumber: ", &(i + 1).to_string(), false)?;
                let mut stack: Vec<_> = dict.get(b"A").cloned().into_iter().collect();
                let mut seen = BTreeSet::new();
                while let Some(raw) = stack.pop() {
                    obj.tokens.consume(1).ok_or(INVALID)?;
                    if raw.reference().is_some_and(|reference| !seen.insert(reference)) { continue; }
                    let Some(action) = obj.resolve(&raw) else { continue; };
                    if let Value::Array(actions) = action {
                        stack.extend(actions.into_iter().rev());
                        continue;
                    }
                    if !matches!(action, Value::Dict(_)) { continue; }
                    if action.get(b"S").and_then(|v| obj.resolve(v))
                        .is_some_and(|kind| kind.word()
                            .and_then(|word| word.strip_prefix(b"/"))
                            .is_some_and(|name| pdf_string::name_bytes(name) == b"URI"))
                    {
                        line("AnnotActionSubtype: ", "URI", false)?;
                        if let Some(Value::String { bytes, .. }) = action.get(b"URI").and_then(|v| obj.resolve(v)) {
                            line("AnnotActionURI: ", &pdf_string::decode(&bytes), true)?;
                        }
                    }
                    stack.extend(action.get(b"Next").cloned());
                }
            }
        }
        Ok(())
    }
}
