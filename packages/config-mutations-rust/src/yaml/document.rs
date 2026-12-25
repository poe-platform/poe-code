//! Flat syntax spans for source-preserving YAML mapping edits.
//! Semantic composition remains the YAML codec's responsibility.
use super::{
    Error,
    syntax::{
        parser::{Event, Parser},
        scanner::TScalarStyle,
    },
};
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Scalar,
    Mapping,
    Sequence,
    Alias,
}
#[derive(Clone, Debug)]
pub struct Node {
    pub kind: Kind,
    pub start: usize,
    pub end: usize,
    pub text: Vec<u16>,
    pub quoted: bool,
    /// Literal (`|`) or folded (`>`) block scalar presentation.
    pub block: Option<char>,
    /// Resolved explicit tag; implicit schema tags are absent.
    pub tag: Option<Vec<u16>>,
    /// None for string scalars or collection nodes; non-string scalars retain schema types.
    pub scalar: Option<crate::value::Value>,
    pub flow: bool,
    pub anchor: Option<Vec<u16>>,
    pub children: Vec<usize>,
}
#[derive(Clone, Debug)]
pub struct Document {
    pub root: usize,
    pub nodes: Vec<Node>,
    /// Document boundary, including layout after the root collection.
    pub end: usize,
}
fn line_start<const UNICODE: bool>(source: &[u16], offset: usize) -> usize {
    source[..offset.min(source.len())]
        .iter()
        .rposition(|u| *u == 10 || UNICODE && matches!(*u, 133 | 0x2028 | 0x2029))
        .map_or(0, |i| i + 1)
}
pub fn scan(source: &[u16]) -> Result<Document, Error> {
    scan_impl::<false, false>(source)
}

/// Scan Go YAML input without changing configuration YAML semantics.
pub fn scan_yq(source: &[u16]) -> Result<Document, Error> {
    scan_impl::<true, false>(source)
}

/// Scan only the first Go YAML document, leaving subsequent documents unread.
pub fn scan_yq_first(source: &[u16]) -> Result<Document, Error> {
    scan_impl::<true, true>(source)
}

fn scan_impl<const UNICODE: bool, const FIRST: bool>(source: &[u16]) -> Result<Document, Error> {
    let mut parser = Parser::<_, UNICODE>::new(source.iter().copied());
    let mut nodes: Vec<Node> = vec![];
    let mut stack: Vec<usize> = vec![];
    let mut root = None;
    let mut documents = 0;
    let mut tag_units = 0usize;
    let mut end = source.len();
    loop {
        let (event, mark) = parser.next_token().map_err(|e| Error {
            reason: e.info().into(),
            offset: e.marker().index(),
            line: e.marker().line(),
            column: e.marker().col() + 1,
        })?;
        let start = mark.index().min(source.len());
        match event {
            Event::StreamEnd => break,
            Event::DocumentEnd if FIRST => {
                end = start;
                break;
            }
            Event::DocumentStart => {
                documents += 1;
                if documents > 1 {
                    return Err(Error {
                        reason: "Multiple YAML documents are not supported".into(),
                        offset: start,
                        line: mark.line(),
                        column: mark.col() + 1,
                    });
                }
            }
            Event::MappingEnd | Event::SequenceEnd => {
                let Some(index) = stack.pop() else {
                    return Err(Error {
                        reason: "Unbalanced YAML collection".into(),
                        offset: start,
                        line: mark.line(),
                        column: mark.col() + 1,
                    });
                };
                nodes[index].end = if nodes[index].flow {
                    // An implicit pair ends before its sequence delimiter. Its
                    // key can itself start with '{', sharing the mapping start.
                    let implicit_mapping = nodes[index].kind == Kind::Mapping
                        && (source.get(nodes[index].start) != Some(&123)
                            || nodes[index]
                                .children
                                .first()
                                .is_some_and(|key| nodes[*key].start == nodes[index].start));
                    (start + usize::from(!implicit_mapping)).min(source.len())
                } else if start == source.len() {
                    source.len()
                } else {
                    line_start::<UNICODE>(source, start)
                };
            }
            Event::Scalar(_, _, _, _)
            | Event::MappingStart(_, _)
            | Event::SequenceStart(_, _)
            | Event::Alias(_) => {
                let tag = match &event {
                    Event::Scalar(_, _, _, tag)
                    | Event::MappingStart(_, tag)
                    | Event::SequenceStart(_, tag) => tag.as_ref(),
                    _ => None,
                };
                if let Some(tag) = tag {
                    tag_units = tag_units
                        .saturating_add(tag.handle.len())
                        .saturating_add(tag.suffix.len());
                }
                if stack.len() >= 512 || nodes.len().saturating_add(tag_units) >= 1_048_576 {
                    return Err(Error {
                        reason: "Maximum YAML document syntax budget exceeded".into(),
                        offset: start,
                        line: mark.line(),
                        column: mark.col() + 1,
                    });
                }
                let anchor = match &event {
                    Event::Scalar(_, _, id, _)
                    | Event::MappingStart(id, _)
                    | Event::SequenceStart(id, _) => parser.anchor_names.get(id).cloned(),
                    _ => None,
                };
                let tag = tag.map(|tag| tag.handle.iter().chain(&tag.suffix).copied().collect());
                let block = match &event {
                    Event::Scalar(_, TScalarStyle::Literal, _, _) => Some('|'),
                    Event::Scalar(_, TScalarStyle::Folded, _, _) => Some('>'),
                    _ => None,
                };
                let (kind, text, quoted, flow, scalar) = match event {
                    Event::Scalar(text, style, _, tag) => {
                        let resolved = super::scalar::resolve(
                            &String::from_utf16_lossy(&text),
                            style,
                            tag.as_ref(),
                            mark,
                            parser.version == (1, 1),
                        )?;
                        let scalar = if matches!(resolved, crate::value::Value::String(_)) {
                            None
                        } else {
                            Some(resolved)
                        };
                        (
                            Kind::Scalar,
                            text,
                            matches!(
                                style,
                                TScalarStyle::SingleQuoted | TScalarStyle::DoubleQuoted
                            ),
                            false,
                            scalar,
                        )
                    }
                    Event::MappingStart(_, _) => (
                        Kind::Mapping,
                        vec![],
                        false,
                        source.get(start) == Some(&123)
                            || stack.last().is_some_and(|parent| nodes[*parent].flow),
                        None,
                    ),
                    Event::SequenceStart(_, _) => (
                        Kind::Sequence,
                        vec![],
                        false,
                        source.get(start) == Some(&91),
                        None,
                    ),
                    Event::Alias(id) => (
                        Kind::Alias,
                        parser.anchor_names[&id].clone(),
                        false,
                        false,
                        None,
                    ),
                    _ => unreachable!(),
                };
                let index = nodes.len();
                nodes.push(Node {
                    kind,
                    start,
                    end: start,
                    text,
                    quoted,
                    block,
                    tag,
                    scalar,
                    flow,
                    anchor,
                    children: vec![],
                });
                if let Some(parent) = stack.last() {
                    nodes[*parent].children.push(index);
                } else {
                    root = Some(index);
                }
                if matches!(kind, Kind::Mapping | Kind::Sequence) {
                    stack.push(index);
                }
            }
            _ => {}
        }
    }
    let source = &source[..end];
    let root = root.unwrap_or_else(|| {
        nodes.push(Node {
            kind: Kind::Scalar,
            start: 0,
            end: source.len(),
            text: vec![],
            quoted: false,
            block: None,
            tag: None,
            scalar: None,
            flow: false,
            anchor: None,
            children: vec![],
        });
        nodes.len() - 1
    });
    // Leaf spans include following layout, ending at the next syntactic node.
    for index in 0..nodes.len() {
        if matches!(nodes[index].kind, Kind::Scalar | Kind::Alias) {
            nodes[index].end = nodes
                .get(index + 1)
                .map_or(source.len(), |next| next.start)
                .max(nodes[index].start);
        }
    }
    if !nodes[root].flow {
        nodes[root].end = source.len();
    }
    Ok(Document { root, nodes, end })
}

/// Find the colon and following entry delimiter for a scalar key in the selected mapping.
/// For a missing key return the position before the closing brace or document end.
/// The scanner distinguishes mapping punctuation from quoted or nested content.
pub fn mapping_slot(
    source: &[u16],
    doc: &Document,
    id: usize,
    name: &[u16],
) -> (Option<usize>, usize) {
    use super::syntax::scanner::{Scanner, TokenType as T};
    let root = &doc.nodes[id];
    let pair = root.children.as_chunks::<2>().0.iter().position(|p| {
        let key = &doc.nodes[p[0]];
        key.kind == Kind::Scalar && key.text == name
    });
    let key_start = pair.map(|i| doc.nodes[root.children[i * 2]].start);
    let next = pair
        .and_then(|i| root.children.get(i * 2 + 2))
        .map(|id| doc.nodes[*id].start);
    let mut colon = None;
    let mut depth = 0;
    let mut end = root.end;
    for token in Scanner::<_>::new(source.iter().copied()) {
        let at = token.0.index().min(source.len());
        if at < root.start {
            continue;
        }
        if at >= root.end {
            break;
        }
        if !root.flow && next.is_some_and(|n| at >= n) {
            end = line_start::<false>(source, at);
            break;
        }
        match token.1 {
            T::Value if colon.is_none() && key_start.is_some_and(|k| at >= k) => colon = Some(at),
            T::FlowMappingStart | T::FlowSequenceStart => depth += 1,
            T::FlowMappingEnd if root.flow && depth == 1 => {
                end = at;
                break;
            }
            T::FlowMappingEnd | T::FlowSequenceEnd => depth -= 1,
            T::FlowEntry
                if root.flow
                    && depth == 1
                    && pair.is_some()
                    && key_start.is_some_and(|k| at > k) =>
            {
                end = at;
                break;
            }
            T::DocumentEnd => {
                end = at;
                break;
            }
            _ => {}
        }
    }
    (colon, end)
}
