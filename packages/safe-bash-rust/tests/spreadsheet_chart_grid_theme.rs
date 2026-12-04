use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::spreadsheet::Spreadsheet;

const LIMIT: usize = 64 * 1024 * 1024;
// Reduced theme from PhpSpreadsheet 32readwriteLineChart4.xlsx. Excel Online
// renders its automatic major/minor grids as #868686/#B7B7B7, respectively.
const THEME: &str = r#"<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="Office"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1></a:clrScheme><a:fmtScheme name="Office"><a:lnStyleLst><a:ln w="9525" cap="flat"><a:solidFill><a:schemeClr val="phClr"><a:shade val="95000"/><a:satMod val="105000"/></a:schemeClr></a:solidFill><a:prstDash val="solid"/></a:ln></a:lnStyleLst></a:fmtScheme></a:themeElements></a:theme>"#;

fn chart(style: &str, line: &str) -> String {
    let grids = format!(
        r#"<c:majorGridlines><c:spPr>{line}</c:spPr></c:majorGridlines><c:minorGridlines/>"#
    );
    format!(
        r#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">{style}<c:chart><c:plotArea><c:lineChart><c:ser><c:idx val="0"/><c:order val="0"/><c:val><c:numLit><c:ptCount val="4"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>2</c:v></c:pt><c:pt idx="2"><c:v>3</c:v></c:pt><c:pt idx="3"><c:v>4</c:v></c:pt></c:numLit></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:lineChart><c:catAx><c:axId val="1"/><c:axPos val="b"/><c:crossAx val="2"/>{grids}</c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:min val="0"/><c:max val="4"/></c:scaling><c:axPos val="l"/><c:majorUnit val="1"/><c:crossAx val="1"/><c:crossBetween val="between"/>{grids}</c:valAx></c:plotArea></c:chart></c:chartSpace>"#
    )
}
fn attr<'a>(e: &'a Element, key: &str) -> Option<&'a str> {
    e.attrs
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}
fn paths(nodes: &[Node], result: &mut Vec<Element>) {
    for node in nodes {
        if let Node::Element(e) = node {
            if e.tag == "path" && attr(e, "d").is_some_and(|d| d.contains('h') || d.contains('v')) {
                result.push(e.clone());
            }
            paths(&e.children, result);
        }
    }
}
fn render(theme: &str, source: &str) -> (Vec<Element>, String) {
    let mut book = Spreadsheet::new();
    book.options.theme = Some(theme.into());
    let before = book.to_json();
    let svg = book.render_chart(0, source, [480., 288.], LIMIT).unwrap();
    assert_eq!(book.to_json(), before);
    let mut result = Vec::new();
    paths(&xml::parse(&svg, None, None).unwrap().nodes, &mut result);
    (result, svg)
}

fn axes(svg: &str) -> Vec<Element> {
    let document = xml::parse(svg, None, None).unwrap();
    let Node::Element(root) = &document.nodes[0] else { panic!("expected SVG") };
    root.children.iter().filter_map(|node| match node {
        Node::Element(e) if attr(e, "data-axis-line").is_some() => Some(e.clone()),
        _ => None,
    }).collect()
}

fn axis_chart(style: &str, line: &str) -> String {
    chart(style, "")
        .replace("</c:catAx>", &format!("<c:spPr>{line}</c:spPr></c:catAx>"))
        .replace("</c:valAx>", &format!("<c:spPr>{line}</c:spPr></c:valAx>"))
}

#[test]
fn automatic_axes_inherit_chart_style_and_theme_line_paint() {
    // Office chart_crossing02/03 and chart_gridlines05/06 draw both axes
    // in #868686 at one pixel. Axis and major-grid automatic styles agree.
    for (theme, paint) in [(THEME.to_owned(), "#868686"),
        (THEME.replace("000000", "123456"), "#878C96")] {
        for style in ["", r#"<c:style val="1"/>"#, r#"<c:style val="32"/>"#,
            r#"<c:style val="33"/>"#, r#"<c:style val="48"/>"#,
            r#"<c14:style xmlns:c14="http://schemas.microsoft.com/office/drawing/2007/8/2/chart" val="141"/><c:style val="2"/>"#] {
            let (_, svg) = render(&theme, &axis_chart(style, ""));
            let axes = axes(&svg);
            assert_eq!(axes.len(), 2);
            for axis in axes {
                assert_eq!(attr(&axis, "stroke"), Some(paint), "{style}");
                assert_eq!(attr(&axis, "stroke-width"), Some("1.000"));
            }
        }
    }
}

#[test]
fn partial_axis_lines_inherit_paint_width_and_geometry_independently() {
    let theme = THEME.replace("9525", "19050").replace("flat", "rnd")
        .replace("solid\"/>", "dash\"/>");
    for (line, width, dash) in [
        (r#"<a:ln><a:headEnd type="triangle"/></a:ln>"#, "2.000", "6.000 8.000"),
        (r#"<a:ln w="28575"><a:headEnd type="triangle"/></a:ln>"#, "3.000", "9.000 12.000"),
    ] {
        let (_, svg) = render(&theme, &axis_chart("", line));
        let axes = axes(&svg);
        assert_eq!(axes.len(), 2);
        for axis in axes {
            assert_eq!(attr(&axis, "stroke"), Some("#868686"));
            assert_eq!(attr(&axis, "stroke-width"), Some(width));
            assert_eq!(attr(&axis, "stroke-linecap"), Some("round"));
            assert_eq!(attr(&axis, "stroke-dasharray"), Some(dash));
            assert!(attr(&axis, "marker-start").is_some());
        }
        assert_eq!(svg.matches("<marker ").count(), 2);
    }
}

#[test]
fn authored_axis_paint_and_no_fill_override_automatic_lines() {
    let line = r#"<a:ln w="28575" cap="sq"><a:solidFill><a:srgbClr val="123456"><a:alpha val="40000"/></a:srgbClr></a:solidFill><a:prstDash val="dot"/></a:ln>"#;
    let (_, svg) = render(THEME, &axis_chart("", line));
    let authored = axes(&svg);
    assert_eq!(authored.len(), 2);
    for axis in authored {
        assert_eq!(attr(&axis, "stroke"), Some("#123456"));
        assert_eq!(attr(&axis, "stroke-opacity"), Some("0.400000"));
        assert_eq!(attr(&axis, "stroke-width"), Some("3.000"));
        assert_eq!(attr(&axis, "stroke-linecap"), Some("square"));
        assert_eq!(attr(&axis, "stroke-dasharray"), Some("0.000 12.000"));
    }
    let (_, svg) = render(THEME, &axis_chart("", "<a:ln><a:noFill/></a:ln>"));
    let invisible = axes(&svg);
    assert_eq!(invisible.len(), 2);
    for axis in invisible { assert_eq!(attr(&axis, "stroke"), Some("none")); }
}

#[test]
fn automatic_grid_paints_apply_the_theme_after_the_chart_style_tint() {
    for style in [
        "",
        r#"<c:style val="2"/>"#,
        r#"<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:c14="http://schemas.microsoft.com/office/drawing/2007/8/2/chart" Requires="c14"><c14:style val="102"/></mc:Choice><mc:Fallback><c:style val="2"/></mc:Fallback></mc:AlternateContent>"#,
    ] {
        let (grids, _) = render(THEME, &chart(style, ""));
        assert_eq!(
            grids
                .iter()
                .filter(|g| attr(g, "stroke") == Some("#868686"))
                .count(),
            8
        );
        assert_eq!(
            grids
                .iter()
                .filter(|g| attr(g, "stroke") == Some("#B7B7B7"))
                .count(),
            20
        );
    }
}

#[test]
fn partial_grid_outlines_inherit_theme_geometry_and_preserve_authored_arrows() {
    let theme = THEME
        .replace("9525", "19050")
        .replace("flat", "rnd")
        .replace("solid\"/>", "dash\"/>");
    let (grids, svg) = render(
        &theme,
        &chart("", r#"<a:ln><a:headEnd type="triangle"/></a:ln>"#),
    );
    assert_eq!(grids.len(), 28);
    for grid in grids {
        assert_eq!(attr(&grid, "stroke-width"), Some("2.000"));
        assert_eq!(attr(&grid, "stroke-linecap"), Some("round"));
        assert_eq!(attr(&grid, "stroke-dasharray"), Some("6.000 8.000"));
        assert_eq!(
            attr(&grid, "marker-start").is_some(),
            attr(&grid, "stroke") == Some("#868686")
        );
    }
    assert_eq!(svg.matches("<marker ").count(), 2);
}

#[test]
fn authored_grid_paint_width_and_visibility_override_the_theme() {
    let line = r#"<a:ln w="28575" cap="sq"><a:solidFill><a:srgbClr val="123456"><a:alpha val="40000"/></a:srgbClr></a:solidFill><a:prstDash val="dot"/></a:ln>"#;
    let (grids, _) = render(THEME, &chart("", line));
    let authored: Vec<_> = grids
        .iter()
        .filter(|g| attr(g, "stroke") == Some("#123456"))
        .collect();
    assert_eq!(authored.len(), 8);
    for grid in authored {
        assert_eq!(attr(grid, "stroke-opacity"), Some("0.400000"));
        assert_eq!(attr(grid, "stroke-width"), Some("3.000"));
        assert_eq!(attr(grid, "stroke-linecap"), Some("square"));
        assert_eq!(attr(grid, "stroke-dasharray"), Some("0.000 12.000"));
    }
    let (grids, _) = render(THEME, &chart("", "<a:ln><a:noFill/></a:ln>"));
    assert_eq!(
        grids
            .iter()
            .filter(|g| attr(g, "stroke") == Some("none"))
            .count(),
        8
    );
}

#[test]
fn grid_style_variants_and_custom_theme_colors_are_resolved() {
    let theme = THEME.replace("000000", "123456");
    for (style, minor) in [
        (1, "#B8BABF"),
        (32, "#B8BABF"),
        (33, "#B8BABF"),
        (40, "#B8BABF"),
        (41, "#586375"),
        (48, "#586375"),
    ] {
        let (grids, _) = render(&theme, &chart(&format!(r#"<c:style val="{style}"/>"#), ""));
        assert_eq!(
            grids
                .iter()
                .filter(|g| attr(g, "stroke") == Some("#878C96"))
                .count(),
            8
        );
        assert_eq!(
            grids
                .iter()
                .filter(|g| attr(g, "stroke") == Some(minor))
                .count(),
            20
        );
    }
    let source = chart(
        r#"<c14:style xmlns:c14="http://schemas.microsoft.com/office/drawing/2007/8/2/chart" val="141"/><c:style val="2"/>"#,
        "",
    );
    let (grids, _) = render(&theme, &source);
    assert_eq!(
        grids
            .iter()
            .filter(|g| attr(g, "stroke") == Some("#586375"))
            .count(),
        20
    );
}

#[test]
fn invalid_inherited_grid_widths_fail_without_mutating_the_document() {
    for width in ["-1", "NaN", "1e30"] {
        let mut book = Spreadsheet::new();
        book.options.theme = Some(THEME.replace("9525", width));
        let before = book.to_json();
        assert!(
            book.render_chart(0, &chart("", ""), [480., 288.], LIMIT)
                .is_err(),
            "{width}"
        );
        assert_eq!(book.to_json(), before);
    }
}
