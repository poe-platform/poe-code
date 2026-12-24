//! Streaming, namespace-aware XML parser shared by Office packages and shell XML commands.
use std::collections::{HashMap, HashSet};

#[derive(Clone, Debug)]
pub enum Node {
    // The string uses the UTF-8 replacement character for an isolated leading low surrogate.
    Text(String, Option<u16>),
    Cdata(String),
    Markup(String),
    Element(Element),
}

#[derive(Clone, Debug)]
pub struct Element {
    pub tag: String,
    pub namespace: String,
    pub attrs: Vec<(String, String)>,
    pub children: Vec<Node>,
    pub self_closing: bool,
}

impl Drop for Element {
    fn drop(&mut self) {
        let mut pending = std::mem::take(&mut self.children);
        while let Some(node) = pending.pop() {
            if let Node::Element(mut child) = node {
                pending.append(&mut child.children);
            }
        }
    }
}

fn space(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r')
}

fn valid(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\r' | ' '..='\u{d7ff}' | '\u{e000}'..='\u{fffd}' | '\u{10000}'..)
}

fn name_start(c: char) -> bool {
    matches!(c, 'A'..='Z' | '_' | 'a'..='z' | '\u{c0}'..='\u{d6}' | '\u{d8}'..='\u{f6}'
        | '\u{f8}'..='\u{2ff}' | '\u{370}'..='\u{37d}' | '\u{37f}'..='\u{1fff}'
        | '\u{200c}'..='\u{200d}' | '\u{2070}'..='\u{218f}' | '\u{2c00}'..='\u{2fef}'
        | '\u{3001}'..='\u{d7ff}' | '\u{f900}'..='\u{fdcf}' | '\u{fdf0}'..='\u{fffd}'
        | '\u{10000}'..='\u{effff}')
}

fn name_delimiter(c: char) -> bool {
    space(c) || matches!(c, '/' | '=' | '>' | '?')
}

fn name<'a>(input: &mut &'a str) -> Result<&'a str, &'static str> {
    let end = input.find(name_delimiter).unwrap_or(input.len());
    let (name, rest) = input.split_at(end);
    let mut parts = name.split(':');
    for part in parts.by_ref().take(2) {
        let mut chars = part.chars();
        if !chars.next().is_some_and(name_start) || !chars.all(|c| name_start(c) ||
            matches!(c, '-' | '.' | '0'..='9' | '\u{b7}' | '\u{300}'..='\u{36f}' | '\u{203f}'..='\u{2040}')) {
            return Err("invalid qualified name");
        }
    }
    if parts.next().is_some() {
        return Err("invalid qualified name");
    }
    *input = rest;
    Ok(name)
}

fn namespace_attribute(
    key: &str,
    value: &str,
    namespaces: &mut HashMap<String, Vec<String>>,
    declarations: &mut Vec<String>,
) -> Result<(), &'static str> {
    if key == "xmlns" || key.starts_with("xmlns:") {
        let prefix = key.strip_prefix("xmlns:").unwrap_or("");
        if prefix == "xmlns"
            || value == XMLNS
            || (prefix == "xml") != (value == XML)
            || (!prefix.is_empty() && value.is_empty())
        {
            return Err("invalid namespace binding");
        }
        namespaces
            .entry(prefix.into())
            .or_default()
            .push(value.into());
        declarations.push(prefix.into());
    }
    Ok(())
}

type Warnings<'a> = Option<&'a mut Vec<&'static str>>;

fn repair(warnings: &mut Warnings<'_>, message: &'static str) -> Result<(), &'static str> {
    let list = warnings.as_mut().ok_or(message)?;
    if !list.contains(&message) {
        list.push(message);
    }
    Ok(())
}

fn decode(mut s: &str, attr: bool, warnings: &mut Warnings<'_>) -> Result<String, &'static str> {
    let mut out = String::with_capacity(s.len());
    loop {
        let (raw, entity) = s.split_once('&').map_or((s, None), |(a, b)| (a, Some(b)));
        if attr && raw.contains(['\t', '\n']) {
            out.extend(
                raw.chars()
                    .map(|c| if matches!(c, '\t' | '\n') { ' ' } else { c }),
            );
        } else {
            out.push_str(raw);
        }
        let Some(entity) = entity else { return Ok(out) };
        let Some((token, rest)) = entity.split_once(';') else {
            repair(warnings, "unterminated entity")?;
            if attr {
                out.push_str(&entity.replace(['\n', '\t'], " "));
            } else {
                out.push_str(entity);
            }
            return Ok(out);
        };
        s = rest;
        out.push(match token {
            "amp" => '&',
            "lt" => '<',
            "gt" => '>',
            "quot" => '"',
            "apos" => '\'',
            _ => {
                let Some(n) = token.strip_prefix('#') else {
                    repair(warnings, "undeclared entity")?;
                    continue;
                };
                let (radix, digits) = n.strip_prefix('x').map_or((10, n), |s| (16, s));
                if digits.is_empty() {
                    repair(warnings, "undeclared entity")?;
                    continue;
                }
                let mut point = 0u32;
                for c in digits.chars() {
                    point = point * radix + c.to_digit(radix).ok_or("undeclared entity")?;
                    if point > 0x10ffff {
                        return Err("invalid character reference");
                    }
                }
                char::from_u32(point)
                    .filter(|&c| valid(c))
                    .ok_or("invalid character reference")?
            }
        });
    }
}

#[derive(Default)]
pub struct Document {
    pub nodes: Vec<Node>,
    pub encoding: Option<String>,
    pub standalone: Option<String>,
}

fn declaration_field<'a>(s: &mut &'a str, key: &str) -> Option<&'a str> {
    let rest = s.trim_start_matches(space);
    if rest.len() == s.len() {
        return None;
    }
    let rest = rest
        .strip_prefix(key)?
        .trim_start_matches(space)
        .strip_prefix('=')?
        .trim_start_matches(space);
    let q = rest.chars().next().filter(|c| matches!(c, '\'' | '"'))?;
    let (value, tail) = rest[1..].split_once(q)?;
    *s = tail;
    Some(value)
}

fn declaration(
    mut body: &str,
    expected_encoding: Option<&str>,
) -> Option<(Option<String>, Option<String>)> {
    if declaration_field(&mut body, "version")? != "1.0" {
        return None;
    }
    let encoding = declaration_field(&mut body, "encoding");
    if let Some(enc) = encoding
        && (!["utf-8", "utf-16", "utf-16le", "utf-16be"]
            .iter()
            .any(|e| enc.eq_ignore_ascii_case(e))
            || expected_encoding.is_some_and(|e| {
                !enc.eq_ignore_ascii_case(e)
                    && !(enc.eq_ignore_ascii_case("UTF-16") && matches!(e, "UTF-16LE" | "UTF-16BE"))
            }))
    {
        return None;
    }
    let standalone = declaration_field(&mut body, "standalone");
    if !matches!(standalone, None | Some("yes" | "no")) || !body.trim_matches(space).is_empty() {
        return None;
    }
    Some((encoding.map(str::to_owned), standalone.map(str::to_owned)))
}

fn diagnostic(error: &'static str) -> String {
    format!("Invalid XML: {error}")
}

const XML: &str = "http://www.w3.org/XML/1998/namespace";
const XMLNS: &str = "http://www.w3.org/2000/xmlns/";

enum TagPart {
    Name,
    Between(bool),
    Attribute,
    Equals,
    Quote,
    Value(char),
    End(bool),
}

struct StartTag {
    element: Element,
    names: HashSet<String>,
    part: TagPart,
}

pub struct Parser<'a> {
    /// Emit completed elements at this depth; zero retains the whole document.
    pub item_depth: usize,
    pub expected_encoding: Option<&'a str>,
    warnings: Warnings<'a>,
    retain_nodes: bool,
    first: bool,
    has_root: bool,
    doc: Document,
    stack: Vec<Element>,
    namespaces: HashMap<String, Vec<String>>,
    declarations: Vec<String>,
    scope_starts: Vec<usize>,
    pending: String,
    scanned: usize,
    start_tag: Option<StartTag>,
    split_scalar: bool,
    name_end: Option<usize>,
    after_cr: bool,
    started: bool,
}

impl<'a> Parser<'a> {
    pub fn new(
        expected_encoding: Option<&'a str>,
        warnings: Warnings<'a>,
        retain_nodes: bool,
    ) -> Self {
        Self {
            item_depth: 0,
            expected_encoding,
            warnings,
            retain_nodes,
            first: true,
            has_root: false,
            doc: Document::default(),
            stack: Vec::new(),
            namespaces: HashMap::from([("xml".into(), vec![XML.to_owned()])]),
            declarations: Vec::new(),
            scope_starts: Vec::new(),
            pending: String::new(),
            scanned: 0,
            start_tag: None,
            split_scalar: false,
            name_end: None,
            after_cr: false,
            started: false,
        }
    }

    pub fn bind_namespace(&mut self, prefix: &str, uri: &str) {
        self.namespaces
            .insert(prefix.to_owned(), vec![uri.to_owned()]);
    }

    pub fn feed(&mut self, mut chunk: &str) -> Result<(), String> {
        if chunk.is_empty() {
            return Ok(());
        }
        if !self.started {
            chunk = chunk.strip_prefix('\u{feff}').unwrap_or(chunk);
            self.started = true;
        }
        if self.after_cr {
            chunk = chunk.strip_prefix('\n').unwrap_or(chunk);
        }
        self.after_cr = chunk.ends_with('\r');
        let normalized;
        let chunk = if chunk.contains('\r') {
            normalized = chunk.replace("\r\n", "\n").replace('\r', "\n");
            normalized.as_str()
        } else {
            chunk
        };
        if self.warnings.is_some() {
            // Recovery validates every input character before parsing.
            if !chunk.chars().all(valid) {
                return Err(diagnostic("invalid character"));
            }
            self.pending.push_str(chunk);
            return Ok(());
        }
        let mut start = 0;
        let mut units = 0;
        for (offset, c) in chunk.char_indices() {
            if !valid(c) {
                return Err(diagnostic("invalid character"));
            }
            units += c.len_utf16();
            if units >= 512 {
                let end = offset + c.len_utf8();
                self.consume_chunk(&chunk[start..end])?;
                start = end;
                units = 0;
            }
        }
        self.consume_chunk(&chunk[start..])
    }

    fn consume_chunk(&mut self, chunk: &str) -> Result<(), String> {
        if chunk.is_empty() {
            return Ok(());
        }
        self.pending.push_str(chunk);
        let mut pending = std::mem::take(&mut self.pending);
        let rest = self.tokens(&pending, false).map_err(diagnostic)?;
        pending.drain(..pending.len() - rest.len());
        self.pending = pending;
        Ok(())
    }

    fn tokens<'s>(&mut self, mut rest: &'s str, eof: bool) -> Result<&'s str, &'static str> {
        while !rest.is_empty() || eof && self.start_tag.is_some() {
            if self.start_tag.is_some() {
                if !self.read_start(&mut rest, eof)? {
                    break;
                }
                self.scanned = 0;
                continue;
            }
            let end = if !rest.starts_with('<') {
                rest[self.scanned..].find('<').map(|n| n + self.scanned)
            } else if rest == "<"
                || ["<!--", "<![CDATA["]
                    .iter()
                    .any(|p| p.starts_with(rest) && *p != rest)
            {
                None
            } else if rest.starts_with("</") || rest.starts_with("<?") {
                let end = if let Some(end) = self.name_end {
                    end
                } else {
                    let from = self.scanned.max(2);
                    if !eof && !rest[from..].contains(name_delimiter) {
                        break;
                    }
                    let end = 2 + name(&mut &rest[2..])?.len();
                    self.name_end = Some(end);
                    end
                };
                if rest.starts_with("</") {
                    let from = self.scanned.max(end);
                    rest[from..]
                        .char_indices()
                        .find(|&(_, c)| !space(c))
                        .map(|(i, c)| from + i + c.len_utf8())
                } else {
                    let from = self.scanned.saturating_sub(1).max(end);
                    rest.as_bytes()[from..]
                        .windows(2)
                        .position(|p| p == b"?>")
                        .map(|i| from + i + 2)
                }
            } else if let Some((prefix, delimiter)) = [("<!--", "-->"), ("<![CDATA[", "]]>")]
                .into_iter()
                .find(|(p, _)| rest.starts_with(p))
            {
                if prefix == "<![CDATA[" && self.stack.is_empty() {
                    return Err("CDATA outside root");
                }
                let start = self
                    .scanned
                    .saturating_sub(delimiter.len() - 1)
                    .max(prefix.len());
                rest.as_bytes()[start..]
                    .windows(delimiter.len())
                    .position(|s| s == delimiter.as_bytes())
                    .map(|n| start + n + delimiter.len())
            } else if rest.starts_with("<!") {
                return Err("DTD and entity declarations are forbidden");
            } else {
                self.first = false;
                self.scope_starts.push(self.declarations.len());
                self.start_tag = Some(StartTag {
                    element: Element {
                        tag: String::new(),
                        namespace: String::new(),
                        attrs: Vec::new(),
                        children: Vec::new(),
                        self_closing: false,
                    },
                    names: HashSet::new(),
                    part: TagPart::Name,
                });
                self.scanned = 0;
                rest = &rest[1..];
                continue;
            };
            let Some(end) = end.or_else(|| eof.then_some(rest.len())) else {
                break;
            };
            self.consume(&rest[..end])?;
            rest = &rest[end..];
            self.name_end = None;
            self.scanned = 0;
        }
        self.scanned = rest.len();
        Ok(rest)
    }

    fn read_start(&mut self, s: &mut &str, eof: bool) -> Result<bool, &'static str> {
        let tag = self.start_tag.as_mut().unwrap();
        loop {
            if s.is_empty() && !eof {
                return Ok(false);
            }
            match tag.part {
                TagPart::Name | TagPart::Attribute => {
                    if !eof && !s[self.scanned..].contains(name_delimiter) {
                        return Ok(false);
                    }
                    self.scanned = 0;
                    let value = name(s)?.to_owned();
                    if matches!(tag.part, TagPart::Name) {
                        tag.element.tag = value;
                        tag.part = TagPart::Between(false);
                    } else {
                        if !tag.names.insert(value.clone()) {
                            return Err("duplicate attribute");
                        }
                        tag.element.attrs.push((value, String::new()));
                        tag.part = TagPart::Equals;
                    }
                }
                TagPart::Between(had_space) => {
                    let rest = s.trim_start_matches(space);
                    let spaced = had_space || rest.len() != s.len();
                    *s = rest;
                    if rest.is_empty() && !eof {
                        tag.part = TagPart::Between(spaced);
                        return Ok(false);
                    }
                    let empty = s.starts_with('/');
                    if !(empty || s.starts_with('>') || s.is_empty() && self.warnings.is_some()) {
                        if !spaced {
                            return Err("attributes require whitespace");
                        }
                        tag.part = TagPart::Attribute;
                        continue;
                    }
                    let mut expanded = HashSet::new();
                    for (key, _) in &tag.element.attrs {
                        if let Some((prefix, local)) = key.split_once(':')
                            && prefix != "xmlns"
                            && !prefix.is_empty()
                            && !local.is_empty()
                        {
                            let uri = self
                                .namespaces
                                .get(prefix)
                                .and_then(|b| b.last())
                                .ok_or("unbound attribute prefix")?;
                            if !expanded.insert((uri, local)) {
                                return Err("duplicate expanded attribute");
                            }
                        }
                    }
                    if let Some((prefix, local)) = tag.element.tag.split_once(':')
                        && !prefix.is_empty()
                        && !local.is_empty()
                        && !self.namespaces.contains_key(prefix)
                    {
                        return Err("unbound element prefix");
                    }
                    if self.stack.is_empty() {
                        if self.has_root {
                            return Err("multiple root elements");
                        }
                        self.has_root = true;
                    }
                    if !self.retain_nodes {
                        tag.element.attrs = Vec::new();
                    }
                    if empty {
                        *s = &s[1..];
                    }
                    tag.part = TagPart::End(empty);
                }
                TagPart::Equals | TagPart::Quote => {
                    *s = s.trim_start_matches(space);
                    if s.is_empty() && !eof {
                        return Ok(false);
                    }
                    if matches!(tag.part, TagPart::Equals) {
                        *s = s.strip_prefix('=').ok_or("missing attribute equals")?;
                        tag.part = TagPart::Quote;
                    } else {
                        let q = s
                            .chars()
                            .next()
                            .filter(|c| matches!(c, '\'' | '"'))
                            .ok_or("unquoted attribute")?;
                        *s = &s[1..];
                        tag.part = TagPart::Value(q);
                    }
                }
                TagPart::Value(q) => {
                    let Some(end) = s[self.scanned..].find(q).map(|n| self.scanned + n) else {
                        if eof {
                            return Err("unterminated attribute");
                        }
                        return Ok(false);
                    };
                    self.scanned = 0;
                    let raw = &s[..end];
                    if raw.contains('<') {
                        return Err("less-than in attribute");
                    }
                    let (key, value) = tag.element.attrs.last_mut().unwrap();
                    *value = decode(raw, true, &mut self.warnings)?;
                    namespace_attribute(key, value, &mut self.namespaces, &mut self.declarations)?;
                    *s = &s[end + 1..];
                    tag.part = TagPart::Between(false);
                }
                TagPart::End(empty) => {
                    if !s.starts_with('>') {
                        repair(&mut self.warnings, "unterminated start tag")?;
                    }
                    // The reference parser consumes one UTF-16 unit here. Keep
                    // a split scalar with the next text token so its validation
                    // and node boundaries still follow the normal text path.
                    if let Some(c) = s.chars().next() {
                        self.split_scalar = c.len_utf16() == 2;
                        if !self.split_scalar {
                            *s = &s[c.len_utf8()..];
                        }
                    }
                    let mut el = self.start_tag.take().unwrap().element;
                    el.self_closing = empty;
                    let prefix = el
                        .tag
                        .split_once(':')
                        .filter(|(prefix, local)| !prefix.is_empty() && !local.is_empty())
                        .map_or("", |(prefix, _)| prefix);
                    el.namespace = self
                        .namespaces
                        .get(prefix)
                        .and_then(|bindings| bindings.last())
                        .cloned()
                        .unwrap_or_default();
                    if empty {
                        self.attach(Node::Element(el));
                    } else {
                        self.stack.push(el);
                    }
                    return Ok(true);
                }
            }
        }
    }

    fn consume(&mut self, s: &str) -> Result<(), &'static str> {
        let Self {
            doc,
            warnings,
            stack,
            ..
        } = self;
        let first = self.first;
        self.first = false;
        let node = if let Some(rest) = s.strip_prefix("<!--") {
            let comment = rest.strip_suffix("-->").ok_or("malformed comment")?;
            if comment.contains("--") || comment.ends_with('-') {
                return Err("malformed comment");
            }
            Node::Markup(format!("<!--{comment}-->"))
        } else if let Some(rest) = s.strip_prefix("<![CDATA[") {
            if stack.is_empty() {
                return Err("CDATA outside root");
            }
            let body = rest.strip_suffix("]]>").ok_or("unterminated CDATA")?;
            Node::Cdata(body.into())
        } else if s.starts_with("<!") {
            return Err("DTD and entity declarations are forbidden");
        } else if s.starts_with("<?") {
            let end = self.name_end.unwrap();
            let target = &s[2..end];
            let rest = &s[end..];
            let body = rest
                .strip_suffix("?>")
                .ok_or("unterminated processing instruction")?;
            if target.eq_ignore_ascii_case("xml") {
                if !first || target != "xml" {
                    return Err("unsupported XML declaration");
                }
                (doc.encoding, doc.standalone) = declaration(body, self.expected_encoding)
                    .ok_or("unsupported XML declaration")?;
                return Ok(());
            }
            if !body.is_empty() && !body.starts_with(space) {
                return Err("invalid processing instruction");
            }
            let data = body.trim_start_matches(space);
            Node::Markup(if data.is_empty() {
                format!("<?{target}?>")
            } else {
                format!("<?{target} {data}?>")
            })
        } else if s.starts_with("</") {
            let split = self.name_end.unwrap();
            let end = &s[2..split];
            let closed = if s[split..].trim_start_matches(space) == ">" {
                stack.pop()
            } else {
                None
            };
            if closed.as_ref().is_none_or(|el| el.tag != end) {
                repair(warnings, "mismatched closing tag")?;
            }
            let Some(el) = closed else {
                return Ok(());
            };
            Node::Element(el)
        } else if s.starts_with('<') {
            return Err("invalid qualified name");
        } else {
            let text = s;
            if text.contains("]]>") {
                return Err("CDATA terminator in text");
            }
            if stack.is_empty() {
                if !text.chars().all(space) {
                    return Err("text outside the root");
                }
                return Ok(());
            }
            let (text, low) = if std::mem::take(&mut self.split_scalar) {
                let c = text.chars().next().unwrap();
                (&text[c.len_utf8()..], Some(c.encode_utf16(&mut [0; 2])[1]))
            } else {
                (text, None)
            };
            let mut decoded = decode(text, false, warnings)?;
            if low.is_some() {
                decoded.insert(0, char::REPLACEMENT_CHARACTER);
            }
            if decoded.is_empty() {
                return Ok(());
            }
            Node::Text(decoded, low)
        };
        self.attach(node);
        Ok(())
    }

    fn attach(&mut self, node: Node) {
        if matches!(&node, Node::Element(_)) {
            for prefix in self.declarations.drain(self.scope_starts.pop().unwrap()..) {
                let bindings = self.namespaces.get_mut(&prefix).unwrap();
                bindings.pop();
                if bindings.is_empty() {
                    self.namespaces.remove(&prefix);
                }
            }
        }
        if !self.retain_nodes {
            return;
        }
        if self.item_depth > 0 && self.stack.len() < self.item_depth {
            if self.stack.len() + 1 == self.item_depth && matches!(node, Node::Element(_)) {
                self.doc.nodes.push(node);
            }
            return;
        }
        if let Some(parent) = self.stack.last_mut() {
            parent.children.push(node);
        } else {
            self.doc.nodes.push(node);
        }
    }

    /// Drain completed items without retaining already-emitted subtrees.
    pub fn take_items(&mut self) -> Vec<Node> {
        std::mem::take(&mut self.doc.nodes)
    }

    pub fn finish(mut self) -> Result<Document, String> {
        let pending = std::mem::take(&mut self.pending);
        self.tokens(&pending, true).map_err(diagnostic)?;
        self.finish_document().map_err(diagnostic)
    }

    fn finish_document(mut self) -> Result<Document, &'static str> {
        if !self.has_root {
            return Err("incomplete document");
        }
        if !self.stack.is_empty() {
            repair(&mut self.warnings, "incomplete document")?;
            if !self.retain_nodes {
                return Ok(self.doc);
            }
            while let Some(el) = self.stack.pop() {
                if let Some(parent) = self.stack.last_mut() {
                    parent.children.push(Node::Element(el));
                } else {
                    self.doc.nodes.push(Node::Element(el));
                }
            }
        }
        Ok(self.doc)
    }
}

pub fn parse(
    src: &str,
    expected_encoding: Option<&str>,
    warnings: Warnings<'_>,
) -> Result<Document, String> {
    let mut parser = Parser::new(expected_encoding, warnings, true);
    let src = src.strip_prefix('\u{feff}').unwrap_or(src);
    if !src.chars().all(valid) {
        return Err(diagnostic("invalid character"));
    }
    let normalized;
    let src = if src.contains('\r') {
        normalized = src.replace("\r\n", "\n").replace('\r', "\n");
        &normalized
    } else {
        src
    };
    parser.tokens(src, true).map_err(diagnostic)?;
    parser.finish_document().map_err(diagnostic)
}
