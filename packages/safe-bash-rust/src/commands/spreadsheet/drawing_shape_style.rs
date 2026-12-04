//! Edit explicit DrawingML paints and stroke properties; keep inherited,
//! unsupported and unrelated shape content intact. Values use OOXML units.
use super::*;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DrawingPaint {
    Automatic,
    None,
    Rgb(String),
    /// Imported theme, gradient, pattern, image or transformed color. Read only.
    Custom,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DrawingStyleEdit {
    Fill(DrawingPaint),
    Outline(DrawingPaint),
    Width(Option<u32>),
    /// OOXML preset, or None to restore inherited dashes.
    Dash(Option<String>),
}
#[derive(Clone, Debug)]
pub struct DrawingShapeStyle {
    pub object: usize,
    pub index: usize,
    pub name: String,
    /// Connectors have no fill control.
    pub fill: Option<DrawingPaint>,
    pub outline: DrawingPaint,
    /// Explicit line width in EMUs; zero is a hairline, None is inherited.
    pub width: Option<u32>,
    /// An explicit OOXML preset, "custom" for unsupported dashes, or inherited.
    pub dash: Option<String>,
    /// Namespace-complete properties for stale-editor comparisons. Inspection
    /// does not write this snapshot back to the drawing.
    pub properties: String,
}
fn fill_node(node: &Element) -> bool {
    node.namespace == MAIN
        && matches!(
            local(node),
            "noFill" | "solidFill" | "gradFill" | "blipFill" | "pattFill" | "grpFill"
        )
}
fn rgb(value: &str) -> bool {
    value.len() == 6 && value.bytes().all(|b| b.is_ascii_hexdigit())
}
fn paint(node: Option<&Element>) -> DrawingPaint {
    let mut fills = node.into_iter().flat_map(children).filter(|e| fill_node(e));
    let Some(fill) = fills.next() else {
        return DrawingPaint::Automatic;
    };
    if fills.next().is_some() {
        return DrawingPaint::Custom;
    }
    match local(fill) {
        "noFill" => DrawingPaint::None,
        "solidFill" => {
            let mut colors = children(fill);
            match (colors.next(), colors.next()) {
                (Some(color), None)
                    if color.namespace == MAIN
                        && local(color) == "srgbClr"
                        && children(color).next().is_none()
                        && attr(color, "val").is_some_and(rgb) =>
                {
                    DrawingPaint::Rgb(attr(color, "val").unwrap().to_ascii_uppercase())
                }
                _ => DrawingPaint::Custom,
            }
        }
        _ => DrawingPaint::Custom,
    }
}
fn dash(value: &str) -> bool {
    matches!(
        value,
        "solid"
            | "dot"
            | "dash"
            | "lgDash"
            | "dashDot"
            | "lgDashDot"
            | "lgDashDotDot"
            | "sysDash"
            | "sysDot"
            | "sysDashDot"
            | "sysDashDotDot"
    )
}
fn describe_style(
    nodes: &[Node],
    target: &Target,
    work: &mut usize,
) -> Result<DrawingShapeStyle, String> {
    let shape = at(nodes, &target.path)?;
    let properties = child(shape, DRAWING, "spPr");
    let line = properties.and_then(|p| child(p, MAIN, "ln"));
    let width = line
        .and_then(|p| attr(p, "w"))
        .map(|w| {
            w.parse::<u32>()
                .ok()
                .filter(|&w| w <= 20116800)
                .ok_or("Invalid drawing line width")
        })
        .transpose()?;
    let mut snapshot = Vec::new();
    for name in ["spPr", "style"] {
        if let Some(node) = child(shape, DRAWING, name) {
            let mut node = copy(node, work)?;
            for (key, value) in &target.namespaces {
                if !node.attrs.iter().any(|(k, _)| k == key) {
                    pay(
                        work,
                        key.len().saturating_add(value.len()).saturating_add(64),
                    )?;
                    node.attrs.push((key.clone(), value.clone()));
                }
            }
            snapshot.push(Node::Element(node));
        }
    }
    let name = child(
        shape,
        DRAWING,
        if local(shape) == "cxnSp" {
            "nvCxnSpPr"
        } else {
            "nvSpPr"
        },
    )
    .and_then(|p| child(p, DRAWING, "cNvPr"))
    .and_then(|p| attr(p, "name"))
    .unwrap_or("");
    pay(work, name.len().saturating_add(256))?;
    Ok(DrawingShapeStyle {
        object: target.object,
        index: target.index,
        name: name.into(),
        fill: (local(shape) != "cxnSp").then(|| paint(properties)),
        outline: paint(line),
        width,
        dash: line
            .and_then(|p| {
                children(p)
                    .find(|p| p.namespace == MAIN && matches!(local(p), "prstDash" | "custDash"))
            })
            .map(|p| {
                if local(p) == "prstDash" {
                    attr(p, "val").filter(|v| dash(v)).unwrap_or("custom")
                } else {
                    "custom"
                }
                .into()
            }),
        properties: drawings::serialize(&snapshot, work)?,
    })
}
fn paint_element(paint: &DrawingPaint) -> Result<Option<Element>, String> {
    match paint {
        DrawingPaint::Automatic => Ok(None),
        DrawingPaint::None => Ok(Some(element("noFill", MAIN))),
        DrawingPaint::Rgb(color) if rgb(color) => {
            let mut fill = element("solidFill", MAIN);
            let mut color_node = element("srgbClr", MAIN);
            color_node
                .attrs
                .push(("val".into(), color.to_ascii_uppercase()));
            fill.children.push(Node::Element(color_node));
            fill.self_closing = false;
            Ok(Some(fill))
        }
        _ => Err("Choose an opaque RGB drawing color, no fill, or automatic".into()),
    }
}
// Replacing a property removes only its schema alternatives. Foreign extension
// elements, geometry, effects, joins and arrowheads keep their authored order.
fn replace(
    parent: &mut Element,
    matches: fn(&Element) -> bool,
    next: Option<Element>,
    before: &[&str],
) {
    let position = parent
        .children
        .iter()
        .position(|n| matches!(n, Node::Element(e) if matches(e)));
    parent
        .children
        .retain(|node| !matches!(node, Node::Element(e) if matches(e)));
    if let Some(next) = next {
        let at = position
            .unwrap_or_else(|| {
                parent.children.iter().position(|node|
            matches!(node, Node::Element(e) if e.namespace == MAIN && before.contains(&local(e))))
            .unwrap_or(parent.children.len())
            })
            .min(parent.children.len());
        parent.children.insert(at, Node::Element(next));
        parent.self_closing = false;
    }
}
fn ensure<'a>(parent: &'a mut Element, ns: &str, name: &str, before: &[&str]) -> &'a mut Element {
    let index = parent
        .children
        .iter()
        .position(|n| matches!(n, Node::Element(e) if e.namespace == ns && local(e) == name))
        .unwrap_or_else(|| {
            let at = parent
                .children
                .iter()
                .position(|n| matches!(n, Node::Element(e) if before.contains(&local(e))))
                .unwrap_or(parent.children.len());
            parent.children.insert(at, Node::Element(element(name, ns)));
            parent.self_closing = false;
            at
        });
    let Node::Element(child) = &mut parent.children[index] else {
        unreachable!()
    };
    child
}
impl Drawing {
    /// Inspect fill and line overrides on shapes, text boxes and connectors,
    /// including nested groups. Chart frames and pictures are not shape styles.
    pub fn shape_styles(
        &self,
        object: usize,
        work: &mut usize,
    ) -> Result<Vec<DrawingShapeStyle>, String> {
        let (_, bytes) = self.parts.get(&self.root).ok_or("Missing drawing root")?;
        let nodes = drawings::parse(&office_xml::decode(bytes)?, work)?;
        targets(&nodes, Some(object), &["sp", "cxnSp"], work)?
            .iter()
            .map(|t| describe_style(&nodes, t, work))
            .collect()
    }
    /// Apply a bounded batch atomically, returning affected (anchor, shape)
    /// indices, including unambiguous alternate representations. Empty and
    /// unchanged batches preserve the exact original package bytes.
    pub fn set_shape_style(
        &mut self,
        object: usize,
        index: usize,
        edits: &[DrawingStyleEdit],
        work: &mut usize,
    ) -> Result<Vec<(usize, usize)>, String> {
        let (_, bytes) = self.parts.get(&self.root).ok_or("Missing drawing root")?;
        let nodes = drawings::parse(&office_xml::decode(bytes)?, work)?;
        let all = targets(&nodes, None, &["sp", "cxnSp"], work)?;
        let target = all
            .iter()
            .find(|t| t.object == object && t.index == index)
            .ok_or("Unknown drawing shape")?;
        if edits.is_empty() {
            return Ok(Vec::new());
        }
        let targets = alternatives(&nodes, target, &all, work)?;
        self.apply_shape_styles(nodes, targets, edits, work)
    }
    /// Replay one authored shape override without modifying alternate branches.
    /// Each representation can retain its own independently recorded history.
    pub fn restore_shape_style(
        &mut self,
        object: usize,
        index: usize,
        edits: &[DrawingStyleEdit],
        work: &mut usize,
    ) -> Result<(), String> {
        let (_, bytes) = self.parts.get(&self.root).ok_or("Missing drawing root")?;
        let nodes = drawings::parse(&office_xml::decode(bytes)?, work)?;
        let targets = targets(&nodes, Some(object), &["sp", "cxnSp"], work)?;
        let target = targets
            .into_iter()
            .find(|t| t.index == index)
            .ok_or("Unknown drawing shape")?;
        self.apply_shape_styles(nodes, vec![target], edits, work)?;
        Ok(())
    }
    fn apply_shape_styles(
        &mut self,
        mut nodes: Vec<Node>,
        targets: Vec<Target>,
        edits: &[DrawingStyleEdit],
        work: &mut usize,
    ) -> Result<Vec<(usize, usize)>, String> {
        pay(work, edits.len().saturating_mul(256))?;
        let mut keys = BTreeSet::new();
        for edit in edits {
            let key = match edit {
                DrawingStyleEdit::Fill(p) | DrawingStyleEdit::Outline(p) => {
                    if let DrawingPaint::Rgb(s) = p {
                        pay(work, s.len())?;
                    }
                    paint_element(p)?;
                    usize::from(matches!(edit, DrawingStyleEdit::Outline(_)))
                }
                DrawingStyleEdit::Width(w) => {
                    if w.is_some_and(|w| w > 20116800) {
                        return Err("Invalid drawing line width".into());
                    }
                    2
                }
                DrawingStyleEdit::Dash(d) => {
                    if let Some(d) = d {
                        pay(work, d.len())?;
                        if !dash(d) {
                            return Err("Invalid drawing line dash".into());
                        }
                    }
                    3
                }
            };
            if !keys.insert(key) {
                return Err("Duplicate drawing style property".into());
            }
        }
        let mut changed = Vec::new();
        for target in targets {
            let current = describe_style(&nodes, &target, work)?;
            let shape = at_mut(&mut nodes, &target.path)?;
            let mut edited = false;
            for edit in edits {
                let same_paint = |a: &DrawingPaint, b: &DrawingPaint| match (a, b) {
                    (DrawingPaint::Rgb(a), DrawingPaint::Rgb(b)) => a.eq_ignore_ascii_case(b),
                    _ => a == b,
                };
                let same = match edit {
                    DrawingStyleEdit::Fill(p) => {
                        let old = current
                            .fill
                            .as_ref()
                            .ok_or("Connectors have no editable fill")?;
                        same_paint(old, p)
                    }
                    DrawingStyleEdit::Outline(p) => same_paint(&current.outline, p),
                    DrawingStyleEdit::Width(w) => current.width == *w,
                    DrawingStyleEdit::Dash(d) => current.dash == *d,
                };
                if same {
                    continue;
                }
                pay(work, 1024)?;
                let properties = ensure(shape, DRAWING, "spPr", &["style", "txBody", "extLst"]);
                match edit {
                    DrawingStyleEdit::Fill(p) => replace(
                        properties,
                        fill_node,
                        paint_element(p)?,
                        &["ln", "effectLst", "effectDag", "scene3d", "sp3d", "extLst"],
                    ),
                    DrawingStyleEdit::Outline(p) => {
                        let line = ensure(
                            properties,
                            MAIN,
                            "ln",
                            &["effectLst", "effectDag", "scene3d", "sp3d", "extLst"],
                        );
                        replace(
                            line,
                            fill_node,
                            paint_element(p)?,
                            &[
                                "prstDash", "custDash", "round", "bevel", "miter", "headEnd",
                                "tailEnd", "extLst",
                            ],
                        );
                    }
                    DrawingStyleEdit::Width(w) => {
                        let line = ensure(
                            properties,
                            MAIN,
                            "ln",
                            &["effectLst", "effectDag", "scene3d", "sp3d", "extLst"],
                        );
                        line.attrs.retain(|(k, _)| k != "w");
                        if let Some(w) = w {
                            line.attrs.push(("w".into(), w.to_string()));
                        }
                    }
                    DrawingStyleEdit::Dash(d) => {
                        let line = ensure(
                            properties,
                            MAIN,
                            "ln",
                            &["effectLst", "effectDag", "scene3d", "sp3d", "extLst"],
                        );
                        let next = d.as_ref().map(|d| {
                            let mut e = element("prstDash", MAIN);
                            e.attrs.push(("val".into(), d.clone()));
                            e
                        });
                        replace(
                            line,
                            |e| e.namespace == MAIN && matches!(local(e), "prstDash" | "custDash"),
                            next,
                            &["round", "bevel", "miter", "headEnd", "tailEnd", "extLst"],
                        );
                    }
                }
                edited = true;
            }
            if edited {
                changed.push((target.object, target.index));
            }
        }
        if !changed.is_empty() {
            let source = drawings::serialize(&nodes, work)?;
            self.parts
                .get_mut(&self.root)
                .expect("existing drawing part")
                .1 = Arc::new(source.into_bytes());
        }
        Ok(changed)
    }
}
