//! Editable DrawingML text remains part of the authored worksheet package.
use super::super::drawings;
use super::*;
#[path = "drawing_text_edit.rs"]
pub(in crate::commands::spreadsheet) mod edit;
#[path = "drawing_shape_style.rs"]
mod style;
pub use style::{DrawingPaint, DrawingLineEnd, DrawingShapeStyle, DrawingStyleEdit};
const MAIN: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const DRAWING: &str = super::super::drawings::DRAWING;

#[derive(Clone, Debug)]
pub struct DrawingTextBox {
    /// Anchor ordinal, including alternate-content branches.
    pub object: usize,
    /// Shape ordinal within this anchor, including children of nested groups.
    pub index: usize,
    pub name: String,
    pub text: String,
    /// Standalone DrawingML text body with its inherited namespace bindings.
    pub body: String,
    pub link: Option<String>,
}
fn pay(work: &mut usize, amount: usize) -> Result<(), String> {
    *work = work
        .checked_sub(amount)
        .ok_or("Drawing text exceeds its editing limit")?;
    Ok(())
}
fn copy(node: &Element, work: &mut usize) -> Result<Element, String> {
    let mut pending = vec![(node, 0)];
    while let Some((node, depth)) = pending.pop() {
        if depth > 256 {
            return Err("Drawing exceeds its editing depth limit".into());
        }
        pay(
            work,
            node.tag
                .len()
                .saturating_add(node.namespace.len())
                .saturating_add(128),
        )?;
        for (key, value) in &node.attrs {
            pay(
                work,
                key.len().saturating_add(value.len()).saturating_add(64),
            )?;
        }
        for child in &node.children {
            match child {
                Node::Element(child) => pending.push((child, depth + 1)),
                Node::Text(text, _) | Node::Cdata(text) | Node::Markup(text) => {
                    pay(work, text.len().saturating_add(64))?
                }
            }
        }
    }
    Ok(node.clone())
}
fn local(node: &Element) -> &str {
    node.tag.rsplit(':').next().unwrap()
}
fn child<'a>(node: &'a Element, ns: &str, name: &str) -> Option<&'a Element> {
    children(node).find(|e| e.namespace == ns && local(e) == name)
}
fn element(name: &str, ns: &str) -> Element {
    let prefix = if ns == MAIN { "a" } else { "xdr" };
    Element {
        tag: format!("{prefix}:{name}"),
        namespace: ns.into(),
        attrs: vec![(format!("xmlns:{prefix}"), ns.into())],
        children: Vec::new(),
        self_closing: true,
    }
}
fn empty_body() -> Element {
    let mut body = element("txBody", DRAWING);
    body.children = ["bodyPr", "lstStyle", "p"]
        .map(|name| Node::Element(element(name, MAIN)))
        .to_vec();
    body.self_closing = false;
    body
}
#[derive(Clone)]
struct Target {
    object: usize,
    index: usize,
    path: Vec<usize>,
    namespaces: BTreeMap<String, String>,
}
fn targets(
    nodes: &[Node],
    object: Option<usize>,
    names: &[&str],
    work: &mut usize,
) -> Result<Vec<Target>, String> {
    fn scan<'a>(
        nodes: &'a [Node],
        object: Option<usize>,
        names: &[&str],
        ordinal: &mut usize,
        active: bool,
        path: &mut Vec<usize>,
        scopes: &mut Vec<&'a Element>,
        found: &mut Vec<Target>,
        work: &mut usize,
    ) -> Result<(), String> {
        if path.len() > 256 {
            return Err("Drawing exceeds its editing depth limit".into());
        }
        for (index, node) in nodes.iter().enumerate() {
            let Node::Element(node) = node else { continue };
            pay(work, 128)?;
            path.push(index);
            scopes.push(node);
            let active = if is_anchor(node) {
                let matches = object.is_none_or(|object| *ordinal == object);
                *ordinal += 1;
                matches
            } else {
                active
            };
            if active && node.namespace == DRAWING && names.contains(&local(node)) {
                let mut namespaces = BTreeMap::new();
                for scope in scopes.iter() {
                    for (key, value) in &scope.attrs {
                        if key == "xmlns" || key.starts_with("xmlns:") {
                            pay(
                                work,
                                key.len().saturating_add(value.len()).saturating_add(64),
                            )?;
                            namespaces.insert(key.clone(), value.clone());
                        }
                    }
                }
                found.push(Target {
                    object: *ordinal - 1,
                    index: 0,
                    path: path.clone(),
                    namespaces,
                });
            }
            scan(
                &node.children,
                object,
                names,
                ordinal,
                active,
                path,
                scopes,
                found,
                work,
            )?;
            scopes.pop();
            path.pop();
        }
        Ok(())
    }
    let mut found = Vec::new();
    let mut count = 0;
    scan(
        nodes,
        object,
        names,
        &mut count,
        false,
        &mut Vec::new(),
        &mut Vec::new(),
        &mut found,
        work,
    )?;
    if object.is_some_and(|object| object >= count) {
        return Err("Unknown drawing object".into());
    }
    let mut counts = BTreeMap::new();
    for target in &mut found {
        let count = counts.entry(target.object).or_insert(0);
        target.index = *count;
        *count += 1;
    }
    Ok(found)
}
fn at<'a>(nodes: &'a [Node], path: &[usize]) -> Result<&'a Element, String> {
    let (&index, rest) = path.split_first().ok_or("Missing drawing text path")?;
    let Some(Node::Element(node)) = nodes.get(index) else {
        return Err("Missing drawing text shape".into());
    };
    if rest.is_empty() {
        Ok(node)
    } else {
        at(&node.children, rest)
    }
}
// AlternateContent can contain complete anchors or alternative shapes inside
// a group. Update each unambiguous representation of the selected shape. An
// image fallback cannot be rewritten as editable text without losing content.
fn alternatives(
    nodes: &[Node],
    target: &Target,
    all: &[Target],
    work: &mut usize,
) -> Result<Vec<Target>, String> {
    const MC: &str = "http://schemas.openxmlformats.org/markup-compatibility/2006";
    fn shape_id(node: &Element) -> Option<&str> {
        child(
            node,
            DRAWING,
            if local(node) == "cxnSp" {
                "nvCxnSpPr"
            } else {
                "nvSpPr"
            },
        )
        .and_then(|n| child(n, DRAWING, "cNvPr"))
        .and_then(|n| attr(n, "id"))
    }
    let id = shape_id(at(nodes, &target.path)?);
    let mut paths = BTreeSet::from([target.path.clone()]);
    let mut pending = vec![target.path.clone()];
    let mut visited = BTreeSet::new();
    while let Some(path) = pending.pop() {
        for depth in 1..path.len() {
            let ancestor = &path[..depth];
            let node = at(nodes, ancestor)?;
            if node.namespace != MC
                || local(node) != "AlternateContent"
                || !visited.insert(ancestor.to_vec())
            {
                continue;
            }
            for (index, branch) in node.children.iter().enumerate() {
                let Node::Element(branch) = branch else {
                    continue;
                };
                if branch.namespace != MC || !matches!(local(branch), "Choice" | "Fallback") {
                    continue;
                }
                let mut base = ancestor.to_vec();
                base.push(index);
                pay(work, all.len().saturating_mul(32))?;
                let mut candidates: Vec<_> = all
                    .iter()
                    .filter(|t| t.path.starts_with(&base))
                    .map(|t| t.path.clone())
                    .collect();
                if candidates.len() > 1 {
                    candidates
                        .retain(|p| id.is_some() && at(nodes, p).ok().and_then(shape_id) == id);
                }
                if candidates.len() != 1 {
                    return Err(
                        "Cannot edit ambiguous or non-text alternate drawing representations"
                            .into(),
                    );
                }
                let candidate = candidates.pop().unwrap();
                if paths.insert(candidate.clone()) {
                    pending.push(candidate);
                }
            }
        }
    }
    Ok(all
        .iter()
        .filter(|t| paths.contains(&t.path))
        .cloned()
        .collect())
}
fn at_mut<'a>(nodes: &'a mut [Node], path: &[usize]) -> Result<&'a mut Element, String> {
    let (&index, rest) = path.split_first().ok_or("Missing drawing text path")?;
    let Some(Node::Element(node)) = nodes.get_mut(index) else {
        return Err("Missing drawing text shape".into());
    };
    if rest.is_empty() {
        Ok(node)
    } else {
        at_mut(&mut node.children, rest)
    }
}
fn body_snapshot(node: &Element, target: &Target, work: &mut usize) -> Result<Element, String> {
    let mut body = if let Some(body) = child(node, DRAWING, "txBody") {
        copy(body, work)?
    } else {
        empty_body()
    };
    for (key, value) in &target.namespaces {
        if !body.attrs.iter().any(|(name, _)| name == key) {
            pay(
                work,
                key.len().saturating_add(value.len()).saturating_add(64),
            )?;
            body.attrs.push((key.clone(), value.clone()));
        }
    }
    Ok(body)
}
fn set_body(node: &mut Element, body: Element, unlink: bool) {
    if let Some(index) = node
        .children
        .iter()
        .position(|n| matches!(n,Node::Element(e) if e.namespace==DRAWING&&local(e)=="txBody"))
    {
        node.children[index] = Node::Element(body);
    } else {
        let index = node
            .children
            .iter()
            .position(|n| matches!(n,Node::Element(e) if local(e)=="extLst"))
            .unwrap_or(node.children.len());
        node.children.insert(index, Node::Element(body));
    }
    node.self_closing = false;
    if unlink {
        node.attrs.retain(|(key, _)| key != "textlink");
    }
}
fn linked(node: &Element) -> bool {
    attr(node, "textlink").is_some_and(|s| !s.trim().is_empty())
}
fn describe(nodes: &[Node], target: &Target, work: &mut usize) -> Result<DrawingTextBox, String> {
    let node = at(nodes, &target.path)?;
    let body = body_snapshot(node, target, work)?;
    Ok(DrawingTextBox {
        object: target.object,
        index: target.index,
        name: child(node, DRAWING, "nvSpPr")
            .and_then(|e| child(e, DRAWING, "cNvPr"))
            .and_then(|e| attr(e, "name"))
            .unwrap_or("")
            .to_owned(),
        text: edit::read(&body, work)?,
        body: drawings::serialize(&[Node::Element(body)], work)?,
        link: attr(node, "textlink")
            .filter(|s| !s.trim().is_empty())
            .map(str::to_owned),
    })
}
impl Drawing {
    /// Inspect ordinary shapes and text boxes within one anchor. Images and
    /// chart frames have no text boxes. Inspection never changes package bytes.
    pub fn text_boxes(
        &self,
        object: usize,
        work: &mut usize,
    ) -> Result<Vec<DrawingTextBox>, String> {
        let (_, bytes) = self.parts.get(&self.root).ok_or("Missing drawing root")?;
        let nodes = drawings::parse(&office_xml::decode(bytes)?, work)?;
        targets(&nodes, Some(object), &["sp"], work)?
            .iter()
            .map(|target| describe(&nodes, target, work))
            .collect()
    }

    /// Replace visible text while retaining unaffected rich-text runs, fields,
    /// paragraph properties and body layout. Explicit permission is required to
    /// replace a linked cell value. Returns updated bodies with their anchor and
    /// shape indices, including alternate representations, for atomic persistence.
    /// Failure leaves every package part unchanged.
    pub fn replace_text(
        &mut self,
        object: usize,
        index: usize,
        text: &str,
        unlink: bool,
        work: &mut usize,
    ) -> Result<Vec<DrawingTextBox>, String> {
        let (_, bytes) = self.parts.get(&self.root).ok_or("Missing drawing root")?;
        let mut nodes = drawings::parse(&office_xml::decode(bytes)?, work)?;
        let all = targets(&nodes, None, &["sp"], work)?;
        let target = all
            .iter()
            .find(|t| t.object == object && t.index == index)
            .ok_or("Unknown drawing text box")?;
        let targets = alternatives(&nodes, target, &all, work)?;
        let mut changed = Vec::new();
        for target in targets {
            let node = at(&nodes, &target.path)?;
            if linked(node) && !unlink {
                return Err("Replace the cell link before editing this text".into());
            }
            let mut body = body_snapshot(node, &target, work)?;
            if edit::replace(&mut body, text, work)? || (unlink && linked(node)) {
                set_body(at_mut(&mut nodes, &target.path)?, body, unlink);
                changed.push(describe(&nodes, &target, work)?);
            }
        }
        if changed.is_empty() {
            return Ok(changed);
        }
        let source = drawings::serialize(&nodes, work)?;
        self.parts
            .get_mut(&self.root)
            .expect("existing drawing part")
            .1 = Arc::new(source.into_bytes());
        Ok(changed)
    }
    /// Restore a standalone rich-text body, for live-document persistence and
    /// Undo. The shape, geometry, sibling objects and related assets stay intact.
    pub fn restore_text(
        &mut self,
        object: usize,
        index: usize,
        body: &str,
        unlink: bool,
        work: &mut usize,
    ) -> Result<(), String> {
        let parsed = drawings::parse(body, work)?;
        let mut roots = parsed.into_iter().filter_map(|node| match node {
            Node::Element(node) => Some(node),
            _ => None,
        });
        let body = roots.next().ok_or("Missing drawing text body")?;
        if roots.next().is_some()
            || body.namespace != DRAWING
            || local(&body) != "txBody"
            || child(&body, MAIN, "bodyPr").is_none()
        {
            return Err("Invalid drawing text body".into());
        }
        edit::read(&body, work)?;
        let (_, bytes) = self.parts.get(&self.root).ok_or("Missing drawing root")?;
        let mut nodes = drawings::parse(&office_xml::decode(bytes)?, work)?;
        let targets = targets(&nodes, Some(object), &["sp"], work)?;
        let target = targets.get(index).ok_or("Unknown drawing text box")?;
        let node = at(&nodes, &target.path)?;
        if linked(node) && !unlink {
            return Err("Replace the cell link before editing this text".into());
        }
        let current =
            drawings::serialize(&[Node::Element(body_snapshot(node, target, work)?)], work)?;
        let next = drawings::serialize(&[Node::Element(copy(&body, work)?)], work)?;
        if current == next && !(unlink && linked(node)) {
            return Ok(());
        }
        set_body(at_mut(&mut nodes, &target.path)?, body, unlink);
        let source = drawings::serialize(&nodes, work)?;
        self.parts
            .get_mut(&self.root)
            .expect("existing drawing part")
            .1 = Arc::new(source.into_bytes());
        Ok(())
    }
}
