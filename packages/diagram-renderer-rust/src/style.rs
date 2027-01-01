#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dark_circuit_keeps_its_canvas_and_mono_readout() {
        let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="300" height="60" font-family="Inter, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"><rect width="100%" height="100%" rx="12" fill="#0b1120"/><text x="24" y="32" fill="#f8fafc">Circuit</text><text x="210" y="32" fill="#94a3b8" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">10 ms</text></svg>"##;
        let result = DrawingStyle::sketch().apply(svg.into(), 65536).unwrap();
        assert!(result.contains("background-color:#0b1120"));
        assert!(result.contains("ui-monospace, SFMono-Regular, Menlo, monospace"));
        assert!(result.contains("#f8fafc") && result.contains("#94a3b8"));
        assert_eq!(result.matches("@font-face").count(), 1);
    }

    #[test]
    fn reapplying_sketch_reuses_the_embedded_face() {
        let style = DrawingStyle::sketch();
        let svg = style
            .apply("<svg><text>Hi</text></svg>".into(), 65536)
            .unwrap();
        assert_eq!(
            style
                .apply(svg, 65536)
                .unwrap()
                .matches("@font-face")
                .count(),
            1
        );
    }

    #[test]
    fn gallery_ink_is_embedded_once_and_counts_toward_the_byte_limit() {
        let style = DrawingStyle::sketch();
        assert_eq!(
            style.font_family.as_deref(),
            Some("Gallery Ink, Chalkboard SE, Bradley Hand, Segoe Print, Comic Sans MS, cursive")
        );
        let svg = "<svg><text>Hello</text><text font-family='Arial'>World</text></svg>";
        let result = style.apply(svg.into(), 65536).unwrap();
        assert_eq!(result.matches("@font-face").count(), 1);
        assert!(result.contains("font-family:'Gallery Ink'"));
        assert!(result.contains("url(data:font/woff2;base64,d09GMg"));
        assert!(result.find("<defs><style>").unwrap() < result.find("<text").unwrap());
        assert_eq!(style.apply(svg.into(), result.len()).unwrap(), result);
        assert_eq!(
            style.apply(svg.into(), result.len() - 1).unwrap_err(),
            "Diagram output byte limit exceeded"
        );
        assert_eq!(
            DrawingStyle::default()
                .apply(svg.into(), svg.len())
                .unwrap(),
            svg
        );
    }

    #[test]
    fn embeds_only_for_text_using_gallery_ink() {
        for svg in [
            "<svg/>",
            "<svg><text font-family='My Hand, Arial, sans-serif'>Hi</text></svg>",
            "<svg><text><tspan font-family='monospace'>42</tspan></text></svg>",
            "<svg><text> </text><text/></svg>",
            "<svg><rect width='20' height='10'/></svg>",
            "<svg><!-- <text>Hello</text> --><defs><text>Hidden</text></defs></svg>",
            "<svg><text font-family='Custom Hand'>Hello</text></svg>",
            "<svg><g font-family='Custom Hand'><text>Hello</text></g></svg>",
        ] {
            let result = DrawingStyle::sketch().apply(svg.into(), 10000).unwrap();
            assert!(!result.contains("@font-face"), "{result}");
        }
        let mut style = DrawingStyle::sketch();
        for family in ["Custom Hand, cursive", "Gallery Ink Extra", "A & \"B\" <C>"] {
            style.font_family = Some(family.into());
            let result = style
                .apply("<svg><text>Hello</text></svg>".into(), 10000)
                .unwrap();
            assert!(!result.contains("@font-face"));
            if family.starts_with("A &") {
                assert!(result.contains("A &amp; &quot;B&quot; &lt;C&gt;"));
            } else {
                assert!(result.contains(family));
            }
        }
        style.font_family = Some("'gallery ink', cursive".into());
        assert!(
            style
                .apply("<svg><text>Hello</text></svg>".into(), 65536)
                .unwrap()
                .contains("@font-face")
        );
        style.font_family = Some("Gallery Ink, A & \"B\" <C>".into());
        let result = style
            .apply("<svg><text>Hello</text></svg>".into(), 65536)
            .unwrap();
        assert!(result.contains("Gallery Ink, A &amp; &quot;B&quot; &lt;C&gt;"));
        assert_eq!(result.matches("@font-face").count(), 1);
    }

    #[test]
    fn default_is_identity_and_budgeted() {
        let svg = "<svg><rect width='20' height='10'/></svg>".to_string();
        assert_eq!(
            DrawingStyle::default()
                .apply(svg.clone(), svg.len())
                .unwrap(),
            svg
        );
        assert!(
            DrawingStyle::default()
                .apply(svg.clone(), svg.len() - 1)
                .is_err()
        );
    }

    #[test]
    fn sketch_is_deterministic_and_preserves_metadata_and_protected_shapes() {
        let svg = "<svg viewBox='0 0 100 100'><title>A &amp; B</title><defs><marker id='arrow'><polygon points='0,0 5,2 0,4'/></marker></defs><line data-id='a&gt;b' x1='0' y1='10' x2='100' y2='10' marker-end='url(#arrow)'/><rect id='n' x='5' y='20' width='40' height='30' fill='gold'/></svg>";
        let style = DrawingStyle::sketch();
        let result = style.apply(svg.into(), 10000).unwrap();
        assert_eq!(style.apply(svg.into(), 10000).unwrap(), result);
        assert!(
            result.contains(
                "<defs><marker id='arrow'><polygon points='0,0 5,2 0,4'/></marker></defs>"
            )
        );
        for kept in [
            "viewBox='0 0 100 100'",
            "<title>A &amp; B</title>",
            "data-id='a&gt;b'",
            "marker-end='url(#arrow)'",
            "id='n'",
            "fill='gold'",
        ] {
            assert!(result.contains(kept), "{result}");
        }
        assert!(result.contains("M 0 10 Q "));
        assert!(result.contains(" 100 10"));
        assert!(result.contains("stroke-linejoin=\"round\""));
        assert!(style.apply(svg.into(), svg.len()).is_err());
    }

    #[test]
    fn styles_defaults_without_replacing_authored_colors_or_hit_targets() {
        let svg = "<svg><text fill='#333' font-family='Arial'>Hello</text><rect width='10' height='20' fill='transparent' pointer-events='all'/><rect width='10' height='20' fill='#ECECFF' stroke='#9370DB'/><path d='M0 0' stroke='gold'/></svg>";
        let result = DrawingStyle::sketch().apply(svg.into(), 65536).unwrap();
        assert!(result.contains("fill=\"#20232b\""));
        assert!(result.contains("fill=\"#e2edff\""));
        assert!(result.contains("stroke='gold'"));
        assert!(
            result
                .contains("<rect width='10' height='20' fill='transparent' pointer-events='all'/>")
        );
        assert!(result.contains("Chalkboard SE"));
        assert!(!result.split('>').next().unwrap().contains(" stroke="));
    }

    #[test]
    fn rejects_unsafe_values_and_preserves_quote_aware_content() {
        let mut style = DrawingStyle::sketch();
        style.ink = Some("url(https://invalid)".into());
        assert!(style.apply("<svg/>".into(), 1000).is_err());
        style.ink = None;
        style.font_family = Some("A & \"B\"".into());
        let result = style
            .apply(
                "<svg data-note='x > y'><text>✓</text><!-- <rect/> --></svg>".into(),
                10000,
            )
            .unwrap();
        assert!(result.contains("data-note='x > y'"));
        assert!(result.contains("A &amp; &quot;B&quot;"));
        assert!(result.contains("<!-- <rect/> -->"));
    }

    #[test]
    fn matches_shared_curve_and_preserves_canvas_geometry() {
        let style = DrawingStyle::sketch();
        let result = style.apply("<svg><rect width='100' height='100' fill='white'/><line x1='0' y1='0' x2='100' y2='0'/></svg>".into(), 10000).unwrap();
        assert!(result.contains("M 0 0 Q 50 -0.94 100 0"), "{result}");
        assert!(
            result.contains("<rect width='100' height='100' fill=\"#ffffff\"/>"),
            "{result}"
        );
    }

    #[test]
    fn adds_inherited_defaults_and_retains_authored_stroke_width() {
        let result = DrawingStyle::sketch().apply("<svg><line stroke-width='1' x2='10'/><text>Hi</text><g fill='gold'><text>Gold</text></g></svg>".into(), 65536).unwrap();
        assert!(result.contains("stroke-width=\"2\""), "{result}");
        assert!(result.contains("stroke-width='1'"));
        assert!(
            result.contains("<text fill=\"#20232b\" stroke=\"none\">Hi</text>"),
            "{result}"
        );
        assert!(
            result.contains("<g fill='gold'><text stroke=\"none\">Gold</text></g>"),
            "{result}"
        );
    }

    #[test]
    fn rounds_real_renderer_nodes_and_preserves_graphviz_arrows() {
        let svg = "<svg viewBox='0 0 100 60'><g class='graph'><rect x='0' y='0' width='100' height='60' fill='white'/><g class='edge'><polygon fill='#637f96' points='90,30 84,28 84,32'/></g><g class='node'><rect fill='#edf5ff' stroke='#7495b8' stroke-width='0.938' x='10' y='10' width='80' height='40' rx='6'/><text font-family='Helvetica' fill='#203c58'>Hello</text></g></g></svg>";
        let result = DrawingStyle::sketch().apply(svg.into(), 65536).unwrap();
        assert!(
            result.contains("<rect x='0' y='0' width='100' height='60' fill=\"#ffffff\"/>"),
            "{result}"
        );
        assert!(
            result.contains("<polygon fill=\"#20232b\" points='90,30 84,28 84,32'/>"),
            "{result}"
        );
        assert!(
            result.contains("M 16 10 Q 50 9.06 84 10 Q 90 10 90 16"),
            "{result}"
        );
        assert!(result.contains("font-family=\"Gallery Ink, Chalkboard SE"));
        assert!(result.contains("stroke-width=\"2\""));
        assert!(!result.contains("stroke-width='0.938'"));
        assert!(!result.contains("rx="));
    }

    #[test]
    fn rounded_rect_radii_follow_svg_fallback_and_clamping() {
        let style = DrawingStyle::sketch();
        let result = style.apply("<svg><rect x='0' y='0' width='20' height='10' ry='30'/><rect x='30' width='20' height='10' rx='0' ry='4'/></svg>".into(), 10000).unwrap();
        assert!(
            result.contains("M 10 0 Q 10 0 10 0 Q 20 0 20 5"),
            "{result}"
        );
        assert!(result.contains("M 30 0 Q "));
        assert!(result.contains(" 50 0 Q "));
    }
}

/// Presentation applied only to trusted SVG emitted by the diagram renderers.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct DrawingStyle {
    pub font_family: Option<String>,
    pub ink: Option<String>,
    pub fill: Option<String>,
    pub paper: Option<String>,
    pub stroke_width: Option<f64>,
    pub roughness: f64,
    pub seed: u32,
}

impl DrawingStyle {
    pub fn sketch() -> Self {
        Self {
            font_family: Some(
                "Gallery Ink, Chalkboard SE, Bradley Hand, Segoe Print, Comic Sans MS, cursive"
                    .into(),
            ),
            ink: Some("#20232b".into()),
            fill: Some("#e2edff".into()),
            paper: Some("#ffffff".into()),
            stroke_width: Some(2.),
            roughness: 1.2,
            seed: 7,
        }
    }

    pub fn apply(&self, svg: String, limit: usize) -> Result<String, String> {
        let limit = limit.min(16_777_216);
        if svg.len() > limit {
            return Err("Diagram output byte limit exceeded".into());
        }
        if self == &Self::default() {
            return Ok(svg);
        }
        if !self.roughness.is_finite()
            || self.roughness < 0.
            || self.stroke_width.is_some_and(|n| !n.is_finite() || n < 0.)
        {
            return Err("Invalid drawing style number".into());
        }
        for color in [&self.ink, &self.fill, &self.paper].into_iter().flatten() {
            if color.len() != 7
                || !color.starts_with('#')
                || !color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
            {
                return Err("Drawing style colors must be #RRGGBB".into());
            }
        }
        // Both the circuit and Mermaid renderers paint their canvas first.
        let mut dark;
        let style = if self.paper.as_deref() == Some("#ffffff")
            && svg
                .split_once("<rect ")
                .and_then(|(_, rest)| rest.split_once('>'))
                .is_some_and(|(rect, _)| {
                    rect.contains("fill=\"#0b1120\"") || rect.contains("fill='#0b1120'")
                }) {
            dark = self.clone();
            dark.paper = Some("#0b1120".into());
            if dark.ink.as_deref() == Some("#20232b") {
                dark.ink = Some("#f8fafc".into());
            }
            if dark.fill.as_deref() == Some("#e2edff") {
                dark.fill = Some("#1e293b".into());
            }
            &dark
        } else {
            self
        };
        let mut out = String::with_capacity(svg.len());
        let mut cursor = 0;
        let mut state = self.seed;
        let mut stack: Vec<Frame<'_>> = Vec::new();
        let mut root_end = None;
        let mut embed_font = false;
        while let Some(relative) = svg[cursor..].find('<') {
            let start = cursor + relative;
            let content = &svg[cursor..start];
            embed_font |= stack.last().is_some_and(|f| {
                f.gallery_ink && matches!(f.name, "text" | "tspan") && !content.trim().is_empty()
            });
            append(&mut out, content, limit)?;
            let end = tag_end(&svg, start).ok_or("Invalid renderer SVG tag")?;
            let tag = &svg[start..end];
            if tag.starts_with("<!") || tag.starts_with("<?") {
                append(&mut out, tag, limit)?;
                cursor = end;
                continue;
            }
            let closing = tag.starts_with("</");
            let name_start = if closing { 2 } else { 1 };
            let name_end = tag[name_start..]
                .find(|c: char| c.is_ascii_whitespace() || c == '/' || c == '>')
                .map_or(tag.len(), |n| name_start + n);
            let name = &tag[name_start..name_end];
            if closing {
                let converted = stack.pop().is_some_and(|frame| frame.converted);
                append(&mut out, if converted { "</path>" } else { tag }, limit)?;
            } else {
                let protected = stack.last().is_some_and(|frame| frame.protected)
                    || matches!(
                        name,
                        "title"
                            | "desc"
                            | "metadata"
                            | "defs"
                            | "marker"
                            | "clipPath"
                            | "mask"
                            | "pattern"
                            | "symbol"
                            | "style"
                            | "script"
                            | "foreignObject"
                    );
                let attrs = attributes(tag, name_end)?;
                let hit = attrs.iter().any(|a| {
                    a.name == "pointer-events"
                        || (a.name == "fill" && a.value == "transparent")
                        || (matches!(a.name, "opacity" | "stroke-opacity" | "fill-opacity")
                            && a.value == "0")
                });
                let canvas = name == "rect"
                    && stack
                        .last()
                        .is_some_and(|frame| frame.name == "svg" || frame.graph)
                    && attrs.iter().any(|a| {
                        a.name == "fill"
                            && matches!(
                                a.value.to_ascii_lowercase().as_str(),
                                "white" | "#fff" | "#ffffff" | "#f8fafc"
                            )
                    })
                    && !attrs
                        .iter()
                        .any(|a| matches!(a.name, "id" | "data-id" | "stroke" | "class" | "style"))
                    && attrs
                        .iter()
                        .filter(|a| matches!(a.name, "x" | "y"))
                        .all(|a| a.value.parse::<f64>() == Ok(0.));
                let inherited_fill = attrs
                    .iter()
                    .find(|a| a.name == "fill")
                    .map(|a| a.value)
                    .or_else(|| stack.last().and_then(|f| f.fill));
                let edge = stack.last().is_some_and(|frame| frame.edge)
                    || attrs.iter().any(|a| {
                        a.name == "class"
                            && a.value
                                .split_ascii_whitespace()
                                .any(|c| matches!(c, "edge" | "mmdc-edge"))
                    });
                let graph = attrs.iter().any(|a| {
                    a.name == "class" && a.value.split_ascii_whitespace().any(|c| c == "graph")
                });
                let (changed, converted) = if protected || hit {
                    (tag.to_string(), false)
                } else {
                    style.tag(
                        tag,
                        name,
                        name_end,
                        &attrs,
                        &mut state,
                        canvas,
                        inherited_fill,
                        edge && name == "polygon",
                    )
                };
                let font = attrs
                    .iter()
                    .find(|a| a.name == "font-family")
                    .map(|a| {
                        if !protected && !hit && default_font(a.value) {
                            self.font_family.as_deref().unwrap_or(a.value)
                        } else {
                            a.value
                        }
                    })
                    .or_else(|| {
                        (name == "svg" && !protected && !hit)
                            .then_some(self.font_family.as_deref())
                            .flatten()
                    });
                let gallery_ink =
                    font.map_or_else(|| stack.last().is_some_and(|f| f.gallery_ink), gallery_ink);
                append(&mut out, &changed, limit)?;
                if !tag.trim_end_matches('>').trim_end().ends_with('/') {
                    if name == "svg" && stack.is_empty() && root_end.is_none() {
                        root_end = Some(out.len());
                    }
                    stack.push(Frame {
                        name,
                        protected,
                        converted,
                        fill: inherited_fill,
                        edge,
                        graph,
                        gallery_ink: !protected && !hit && gallery_ink,
                    });
                }
            }
            cursor = end;
        }
        append(&mut out, &svg[cursor..], limit)?;
        if let Some(root_end) = root_end.filter(|_| embed_font) {
            const FONT: &str = concat!(
                "<defs><style>",
                include_str!("../assets/GalleryInk-Regular.css"),
                "</style></defs>"
            );
            if out.contains(include_str!("../assets/GalleryInk-Regular.css")) {
                return Ok(out);
            }
            if FONT.len() > limit.saturating_sub(out.len()) {
                return Err("Diagram output byte limit exceeded".into());
            }
            out.insert_str(root_end, FONT);
        }
        Ok(out)
    }

    fn tag(
        &self,
        tag: &str,
        name: &str,
        name_end: usize,
        attrs: &[Attribute<'_>],
        state: &mut u32,
        canvas: bool,
        inherited_fill: Option<&str>,
        arrow: bool,
    ) -> (String, bool) {
        let get = |key: &str| attrs.iter().find(|a| a.name == key).map(|a| a.value);
        // Keep authored CSS geometry and arrowhead attachment points intact.
        let path = if !canvas
            && !arrow
            && self.roughness > 0.
            && get("style").is_none()
            && get("class").is_none()
        {
            shape_path(name, attrs, self.roughness, state)
        } else {
            None
        };
        let converted = path.is_some();
        let mut out = String::from("<");
        out.push_str(if converted { "path" } else { name });
        let mut cursor = name_end;
        for attr in attrs {
            out.push_str(&tag[cursor..attr.start]);
            let geometry = converted
                && match name {
                    "rect" => matches!(attr.name, "x" | "y" | "width" | "height" | "rx" | "ry"),
                    "line" => matches!(attr.name, "x1" | "y1" | "x2" | "y2"),
                    "polygon" => attr.name == "points",
                    _ => false,
                };
            if !geometry {
                let color = attr.value.to_ascii_lowercase();
                let replacement = match attr.name {
                    "fill"
                        if canvas
                            && matches!(
                                color.as_str(),
                                "white" | "#fff" | "#ffffff" | "#f8fafc"
                            ) =>
                    {
                        self.paper.as_deref()
                    }
                    "stroke" if default_ink(&color) => self.ink.as_deref(),
                    "fill" if matches!(name, "text" | "tspan") && default_ink(&color) => {
                        self.ink.as_deref()
                    }
                    "fill" if matches!(name, "path" | "polygon") && default_ink(&color) => {
                        self.ink.as_deref()
                    }
                    "fill" if default_fill(&color) => self.fill.as_deref(),
                    "font-family" if default_font(attr.value) => self.font_family.as_deref(),
                    _ => None,
                };
                if let Some(value) = replacement {
                    attribute(&mut out, attr.name, value);
                } else if name == "rect"
                    && !canvas
                    && attr.name == "stroke-width"
                    && get("stroke").is_some_and(|s| default_ink(&s.to_ascii_lowercase()))
                    && matches!(attr.value, "0.938" | "1.25")
                    && self.stroke_width.is_some()
                {
                    attribute(&mut out, attr.name, &number(self.stroke_width.unwrap()));
                } else {
                    out.push_str(&tag[attr.start..attr.end]);
                }
            }
            cursor = attr.end;
        }
        if name == "svg" {
            for (key, value) in [
                ("font-family", self.font_family.as_deref()),
                ("fill", self.fill.as_deref()),
            ] {
                if get(key).is_none() {
                    if let Some(value) = value {
                        out.push(' ');
                        attribute(&mut out, key, value);
                    }
                }
            }
            if get("style").is_none() {
                if let Some(paper) = &self.paper {
                    out.push(' ');
                    attribute(&mut out, "style", &format!("background-color:{paper}"));
                }
            }
            if get("stroke-width").is_none() {
                if let Some(width) = self.stroke_width {
                    out.push(' ');
                    attribute(&mut out, "stroke-width", &number(width));
                }
            }
        }
        if matches!(name, "text" | "tspan") {
            if get("fill").is_none()
                && inherited_fill.is_none_or(|fill| default_ink(&fill.to_ascii_lowercase()))
            {
                if let Some(ink) = &self.ink {
                    out.push(' ');
                    attribute(&mut out, "fill", ink);
                }
            }
            if self.ink.is_some() && get("stroke").is_none() {
                out.push_str(" stroke=\"none\"");
            }
        }
        if let Some(path) = path {
            out.push(' ');
            attribute(&mut out, "d", &path);
            if name == "line" && get("fill").is_none() {
                out.push_str(" fill=\"none\"");
            }
            if get("stroke-linejoin").is_none() {
                out.push_str(" stroke-linejoin=\"round\"");
            }
            if get("stroke-linecap").is_none() {
                out.push_str(" stroke-linecap=\"round\"");
            }
        }
        out.push_str(&tag[cursor..]);
        (out, converted)
    }
}

struct Frame<'a> {
    name: &'a str,
    protected: bool,
    converted: bool,
    fill: Option<&'a str>,
    edge: bool,
    graph: bool,
    gallery_ink: bool,
}

fn append(out: &mut String, value: &str, limit: usize) -> Result<(), String> {
    if value.len() > limit.saturating_sub(out.len()) {
        return Err("Diagram output byte limit exceeded".into());
    }
    out.push_str(value);
    Ok(())
}

fn tag_end(svg: &str, start: usize) -> Option<usize> {
    for (prefix, suffix) in [("<!--", "-->"), ("<![CDATA[", "]]>"), ("<?", "?>")] {
        if svg[start..].starts_with(prefix) {
            return svg[start + prefix.len()..]
                .find(suffix)
                .map(|n| start + prefix.len() + n + suffix.len());
        }
    }
    let mut quote = 0;
    for (offset, byte) in svg.as_bytes()[start + 1..].iter().copied().enumerate() {
        if quote != 0 {
            if byte == quote {
                quote = 0;
            }
        } else if byte == b'\'' || byte == b'"' {
            quote = byte;
        } else if byte == b'>' {
            return Some(start + offset + 2);
        }
    }
    None
}

struct Attribute<'a> {
    name: &'a str,
    value: &'a str,
    start: usize,
    end: usize,
}
fn attributes(tag: &str, mut cursor: usize) -> Result<Vec<Attribute<'_>>, String> {
    let bytes = tag.as_bytes();
    let mut attrs = Vec::new();
    while cursor < bytes.len() {
        while bytes.get(cursor).is_some_and(u8::is_ascii_whitespace) {
            cursor += 1;
        }
        if matches!(bytes.get(cursor), None | Some(b'/' | b'>')) {
            break;
        }
        let start = cursor;
        while bytes
            .get(cursor)
            .is_some_and(|b| !b.is_ascii_whitespace() && *b != b'=')
        {
            cursor += 1;
        }
        let name = &tag[start..cursor];
        while bytes.get(cursor).is_some_and(u8::is_ascii_whitespace) {
            cursor += 1;
        }
        if bytes.get(cursor) != Some(&b'=') {
            return Err("Invalid renderer SVG attribute".into());
        }
        cursor += 1;
        while bytes.get(cursor).is_some_and(u8::is_ascii_whitespace) {
            cursor += 1;
        }
        let quote = *bytes.get(cursor).ok_or("Invalid renderer SVG quote")?;
        if quote != b'\'' && quote != b'"' {
            return Err("Invalid renderer SVG quote".into());
        }
        cursor += 1;
        let value_start = cursor;
        while bytes.get(cursor).is_some_and(|b| *b != quote) {
            cursor += 1;
        }
        let value = &tag[value_start..cursor];
        if cursor == bytes.len() {
            return Err("Unclosed renderer SVG attribute".into());
        }
        cursor += 1;
        attrs.push(Attribute {
            name,
            value,
            start,
            end: cursor,
        });
    }
    Ok(attrs)
}
fn attribute(out: &mut String, name: &str, value: &str) {
    out.push_str(name);
    out.push_str("=\"");
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '"' => out.push_str("&quot;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(ch),
        }
    }
    out.push('"');
}
fn default_ink(color: &str) -> bool {
    matches!(
        color,
        "black"
            | "#000"
            | "#000000"
            | "#333"
            | "#333333"
            | "#9370db"
            | "#0f172a"
            | "#64748b"
            | "#cbd5e1"
            | "#475569"
            | "#7495b8"
            | "#203c58"
            | "#637f96"
    )
}
fn default_fill(color: &str) -> bool {
    matches!(
        color,
        "white" | "#fff" | "#ffffff" | "#ececff" | "#e8e8ff" | "#eff6ff" | "#edf5ff"
    )
}
fn primary_font(font: &str) -> &str {
    font.split(',')
        .next()
        .unwrap_or_default()
        .trim()
        .trim_matches(['\'', '"'])
        .trim_start_matches("&quot;")
        .trim_end_matches("&quot;")
        .trim_start_matches("&#39;")
        .trim_end_matches("&#39;")
}
pub(crate) fn gallery_ink(font: &str) -> bool {
    primary_font(font).eq_ignore_ascii_case("Gallery Ink")
}
pub(crate) fn default_font(font: &str) -> bool {
    matches!(
        primary_font(font).to_ascii_lowercase().as_str(),
        "arial" | "helvetica" | "sans-serif" | "serif" | "inter" | "ui-sans-serif" | "trebuchet ms"
    )
}
fn number(n: f64) -> String {
    let n = if n.abs() < 0.0005 { 0. } else { n };
    format!("{n:.3}")
        .trim_end_matches('0')
        .trim_end_matches('.')
        .to_string()
}
fn shape_path(
    name: &str,
    attrs: &[Attribute<'_>],
    roughness: f64,
    state: &mut u32,
) -> Option<String> {
    let get = |key: &str, default: Option<f64>| -> Option<f64> {
        attrs
            .iter()
            .find(|a| a.name == key)
            .map_or(default, |a| a.value.parse().ok())
            .filter(|n: &f64| n.is_finite() && n.abs() <= 1e9)
    };
    let (points, closed) = match name {
        "line" => (
            vec![
                (get("x1", Some(0.))?, get("y1", Some(0.))?),
                (get("x2", Some(0.))?, get("y2", Some(0.))?),
            ],
            false,
        ),
        "rect" => {
            let (x, y, w, h) = (
                get("x", Some(0.))?,
                get("y", Some(0.))?,
                get("width", None)?,
                get("height", None)?,
            );
            if w <= 0. || h <= 0. {
                return None;
            }
            let has_rx = attrs.iter().any(|a| a.name == "rx");
            let has_ry = attrs.iter().any(|a| a.name == "ry");
            let rx = get(if has_rx { "rx" } else { "ry" }, Some(0.))?;
            let ry = get(if has_ry { "ry" } else { "rx" }, Some(0.))?;
            if rx < 0. || ry < 0. {
                return None;
            }
            let (rx, ry) = (rx.min(w / 2.), ry.min(h / 2.));
            if rx > 0. && ry > 0. {
                let sides = [
                    ((x + rx, y), (x + w - rx, y), (x + w, y), (x + w, y + ry)),
                    (
                        (x + w, y + ry),
                        (x + w, y + h - ry),
                        (x + w, y + h),
                        (x + w - rx, y + h),
                    ),
                    (
                        (x + w - rx, y + h),
                        (x + rx, y + h),
                        (x, y + h),
                        (x, y + h - ry),
                    ),
                    ((x, y + h - ry), (x, y + ry), (x, y), (x + rx, y)),
                ];
                let mut d = format!("M {} {}", number(x + rx), number(y));
                for (a, b, corner, end) in sides {
                    bow(&mut d, a, b, roughness, state);
                    d.push_str(&format!(
                        " Q {} {} {} {}",
                        number(corner.0),
                        number(corner.1),
                        number(end.0),
                        number(end.1)
                    ));
                }
                d.push_str(" Z");
                return Some(d);
            }
            (vec![(x, y), (x + w, y), (x + w, y + h), (x, y + h)], true)
        }
        "polygon" => {
            let value = attrs.iter().find(|a| a.name == "points")?.value;
            let coordinates = value
                .split(|c: char| c == ',' || c.is_ascii_whitespace())
                .filter(|s| !s.is_empty())
                .map(str::parse::<f64>)
                .collect::<Result<Vec<_>, _>>()
                .ok()?;
            if coordinates.len() < 6
                || coordinates.len() % 2 != 0
                || coordinates.iter().any(|n| !n.is_finite() || n.abs() > 1e9)
            {
                return None;
            }
            (
                coordinates.chunks_exact(2).map(|p| (p[0], p[1])).collect(),
                true,
            )
        }
        _ => return None,
    };
    let mut d = format!("M {} {}", number(points[0].0), number(points[0].1));
    let count = if closed {
        points.len()
    } else {
        points.len() - 1
    };
    for i in 0..count {
        let (a, b) = (points[i], points[(i + 1) % points.len()]);
        bow(&mut d, a, b, roughness, state);
    }
    if closed {
        d.push_str(" Z");
    }
    Some(d)
}

fn bow(d: &mut String, a: (f64, f64), b: (f64, f64), roughness: f64, state: &mut u32) {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let length = dx.hypot(dy);
    *state = state.wrapping_mul(1664525).wrapping_add(1013904223);
    // Short segments need less displacement near terminals and corners.
    let scale = (length / 20.).clamp(0.25, 1.);
    let offset =
        scale * (*state as f64 / 4294967296. - 0.5) * 2. * (length * 0.04).min(roughness * 1.5);
    let (cx, cy) = if length == 0. {
        a
    } else {
        (
            (a.0 + b.0) / 2. - dy / length * offset,
            (a.1 + b.1) / 2. + dx / length * offset,
        )
    };
    d.push_str(&format!(
        " Q {} {} {} {}",
        number(cx),
        number(cy),
        number(b.0),
        number(b.1)
    ));
}
