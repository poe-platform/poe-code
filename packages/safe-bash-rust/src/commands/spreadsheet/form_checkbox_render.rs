//! Captions use the same bounded DrawingML layout as other worksheet objects.
use super::*;
use crate::commands::spreadsheet::drawing_package::render::shape::text as drawing_text;

const MAIN: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const DRAWING: &str = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing";

fn element(
    tag: &str,
    namespace: &str,
    attrs: Vec<(String, String)>,
    children: Vec<Node>,
) -> Element {
    Element {
        tag: tag.into(),
        namespace: namespace.into(),
        attrs,
        children,
        self_closing: false,
    }
}
fn node(tag: &str, attrs: &[(&str, &str)], children: Vec<Node>) -> Node {
    Node::Element(element(
        tag,
        MAIN,
        attrs
            .iter()
            .map(|(k, v)| ((*k).into(), (*v).into()))
            .collect(),
        children,
    ))
}
pub(super) fn matching_shape<'a>(
    root: &'a Element,
    id: &str,
    work: &mut usize,
) -> Result<Option<&'a Element>, String> {
    let mut shapes = Vec::new();
    descendants(root, "sp", &mut shapes, work)?;
    for shape in shapes {
        let mut compat = Vec::new();
        descendants(shape, "compatExt", &mut compat, work)?;
        if compat.iter().any(|e| attr(e, "spid") == Some(id))
            || children(shape)
                .find(|e| local(e) == "nvSpPr")
                .and_then(|e| children(e).find(|e| local(e) == "cNvPr"))
                .is_some_and(|e| attr(e, "id") == id.strip_prefix("_x0000_s"))
        {
            return Ok(Some(shape));
        }
    }
    Ok(None)
}

// VML captions are HTML-like rich text, never browser markup. Convert the
// supported font effects to DrawingML, then let the existing renderer escape it.
fn vml_runs(
    e: &Element,
    inherited: &Element,
    output: &mut Vec<Node>,
    work: &mut usize,
) -> Result<(), String> {
    *work = work.checked_sub(128).ok_or(LIMIT)?;
    let mut style = inherited.clone();
    let mut set = |key: &str, value: &str| {
        style.attrs.retain(|(k, _)| k != key);
        style.attrs.push((key.into(), value.into()));
    };
    match local(e) {
        "b" | "strong" => set("b", "1"),
        "i" | "em" => set("i", "1"),
        "u" => set("u", "sng"),
        "s" | "strike" => set("strike", "sngStrike"),
        "br" => {
            output.push(node("a:br", &[], vec![]));
            return Ok(());
        }
        "font" => {
            if let Some(size) = attr(e, "size")
                .and_then(|s| s.parse::<f64>().ok())
                .filter(|s| s.is_finite() && *s > 0.)
            {
                set("sz", &(size * 5.).to_string()); // Excel VML sizes are twips.
            }
            if let Some(face) = attr(e, "face") {
                style
                    .children
                    .retain(|n| !matches!(n, Node::Element(e) if local(e) == "latin"));
                style
                    .children
                    .push(node("a:latin", &[("typeface", face)], vec![]));
            }
            if let Some(color) = attr(e, "color")
                .and_then(|s| s.strip_prefix('#'))
                .filter(|s| s.len() == 6 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            {
                style
                    .children
                    .retain(|n| !matches!(n, Node::Element(e) if local(e) == "solidFill"));
                style.children.push(node(
                    "a:solidFill",
                    &[],
                    vec![node("a:srgbClr", &[("val", color)], vec![])],
                ));
            }
        }
        "script" | "style" => return Ok(()),
        _ => (),
    }
    for child in &e.children {
        match child {
            Node::Element(e) => vml_runs(e, &style, output, work)?,
            Node::Text(t, _) | Node::Cdata(t) => {
                let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
                if !t.is_empty() {
                    *work = work.checked_sub(t.len() + 128).ok_or(LIMIT)?;
                    output.push(node(
                        "a:r",
                        &[],
                        vec![
                            Node::Element(style.clone()),
                            node("a:t", &[], vec![Node::Text(t, None)]),
                        ],
                    ));
                }
            }
            _ => (),
        }
    }
    Ok(())
}
fn vml_caption(shape: Option<&Element>, work: &mut usize) -> Result<Element, String> {
    let client =
        shape.and_then(|s| children(s).find(|e| e.namespace == EXCEL && local(e) == "ClientData"));
    let field = |name| {
        client
            .and_then(|e| children(e).find(|e| local(e) == name))
            .map(text)
    };
    let valign = field("TextVAlign");
    let halign = field("TextHAlign");
    let anchor = match valign.as_deref() {
        Some("Center") => "ctr",
        Some("Bottom") => "b",
        _ => "t",
    };
    let align = match halign.as_deref() {
        Some("Center") => "ctr",
        Some("Right") => "r",
        _ => "l",
    };
    let mut runs = vec![node("a:pPr", &[("algn", align)], vec![])];
    if let Some(textbox) =
        shape.and_then(|s| children(s).find(|e| e.namespace == VML && local(e) == "textbox"))
    {
        vml_runs(
            textbox,
            &element("a:rPr", MAIN, vec![("sz".into(), "800".into())], vec![]),
            &mut runs,
            work,
        )?;
    }
    Ok(element(
        "xdr:sp",
        DRAWING,
        vec![],
        vec![
            Node::Element(element(
                "xdr:spPr",
                DRAWING,
                vec![],
                vec![node("a:noFill", &[], vec![])],
            )),
            Node::Element(element(
                "xdr:txBody",
                DRAWING,
                vec![],
                vec![
                    node(
                        "a:bodyPr",
                        &[
                            ("anchor", anchor),
                            ("lIns", "27432"),
                            ("tIns", "18288"),
                            ("rIns", "0"),
                            ("bIns", "18288"),
                        ],
                        vec![],
                    ),
                    node("a:p", &[], runs),
                ],
            )),
        ],
    ))
}

impl FormControl {
    /// Render a standalone SVG at the requested pixel extent. No package XML is
    /// embedded as markup, and checkbox state is taken from this resolved view.
    pub fn render(
        &self,
        book: &Spreadsheet,
        sheet: usize,
        size: [f64; 2],
        limit: usize,
    ) -> Result<String, String> {
        let [width, height] = size;
        if size.iter().any(|n| !n.is_finite() || *n <= 0. || *n > 1e7) {
            return Err("Invalid checkbox render size".into());
        }
        let source = book.sheets.get(sheet).ok_or("Unknown worksheet")?;
        let mut work = limit;
        let drawing = source
            .drawing
            .as_ref()
            .map(|g| {
                let bytes = &g.parts.get(&g.root).ok_or("Missing drawing root")?.1;
                parse(bytes, &mut work)
            })
            .transpose()?;
        let caption = drawing
            .as_ref()
            .map(|root| matching_shape(root, &self.id, &mut work))
            .transpose()?
            .flatten();
        let fallback;
        let caption = if let Some(caption) = caption {
            caption
        } else {
            let root = source
                .legacy_drawing
                .as_ref()
                .map(|(id, _)| {
                    let graph = book
                        .options
                        .vml_drawings
                        .get(id)
                        .ok_or("Missing checkbox drawing")?;
                    let bytes = &graph
                        .parts
                        .get(&graph.root)
                        .ok_or("Missing checkbox drawing root")?
                        .1;
                    work = work
                        .checked_sub(bytes.len().saturating_mul(16))
                        .ok_or(LIMIT)?;
                    note_vml::parse(bytes)
                })
                .transpose()?;
            let mut shapes = Vec::new();
            if let Some(root) = &root {
                descendants(root, "shape", &mut shapes, &mut work)?;
            }
            fallback = vml_caption(
                shapes
                    .into_iter()
                    .find(|e| attr(e, "id") == Some(self.id.as_str())),
                &mut work,
            )?;
            &fallback
        };
        let theme = book
            .options
            .theme
            .as_ref()
            .map(|theme| {
                work = work
                    .checked_sub(theme.len().saturating_mul(16))
                    .ok_or(LIMIT)?;
                xml::parse(theme, None, None).map(|d| d.nodes)
            })
            .transpose()?
            .unwrap_or_default();
        let side = 13_f64.min(width).min(height);
        let y = (height - side) / 2.;
        let caption = drawing_text::render(
            book,
            sheet,
            caption,
            &theme,
            [side + 2., 0., width, height],
            0,
            &mut work,
        )?;
        let outline = if self.radio.is_some() {
            r#"<circle cx="6.5" cy="6.5" r="6" fill="var(--check-bg)" stroke="var(--check-ink)"/>"#
        } else {
            r#"<rect x="0.5" y="0.5" width="12" height="12" rx="1" fill="var(--check-bg)" stroke="var(--check-ink)"/>"#
        };
        let mark = if self.radio.is_some() {
            if self.checked == Some(true) {
                r#"<circle cx="6.5" cy="6.5" r="3" fill="var(--check-ink)"/>"#
            } else {
                ""
            }
        } else {
            match self.checked {
                Some(true) => {
                    r#"<path d="M3 6.5 5.5 9 10 3.5" fill="none" stroke="var(--check-ink)" stroke-width="1.5"/>"#
                }
                None => r#"<path d="M3 6.5H10" stroke="var(--check-ink)" stroke-width="2"/>"#,
                Some(false) => "",
            }
        };
        let opacity = if self.enabled { 1. } else { 0.5 };
        let svg = format!(
            r##"<svg class="form-checkbox" xmlns="http://www.w3.org/2000/svg" width="{width:.3}" height="{height:.3}" viewBox="0 0 {width:.3} {height:.3}"><style>svg{{--check-ink:#333;--check-bg:#fff}}@media(prefers-color-scheme:dark){{svg{{--check-ink:#ddd;--check-bg:#222}}.form-checkbox text[fill="#000000"]{{fill:#ddd!important}}}}</style><g opacity="{opacity}"><g transform="translate(0 {y:.3}) scale({:.6})">{outline}{mark}</g>{caption}</g></svg>"##,
            side / 13.
        );
        work.checked_sub(svg.len()).ok_or(LIMIT)?;
        Ok(svg)
    }
}
