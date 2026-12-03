use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::spreadsheet::Spreadsheet;

const LIMIT: usize = 64 * 1024 * 1024;
// PhpSpreadsheet 32readwriteLineChart4.xlsx authors this effect independently
// on the Forecast series and its marker. Excel Online visibly renders both.
const GLOW: &str = r#"<a:effectLst><a:glow rad="63500"><a:schemeClr val="accent2"><a:satMod val="175000"/><a:alpha val="40000"/></a:schemeClr></a:glow></a:effectLst>"#;
fn attr<'a>(e: &'a Element, key: &str) -> Option<&'a str> {
    e.attrs
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}
fn elements<'a>(nodes: &'a [Node], tag: &str, out: &mut Vec<&'a Element>) {
    for n in nodes {
        if let Node::Element(e) = n {
            if e.tag == tag {
                out.push(e);
            }
            elements(&e.children, tag, out);
        }
    }
}
fn chart(line: &str, marker: &str, points: &str) -> String {
    format!(
        r#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:plotArea><c:lineChart><c:ser><c:idx val="0"/><c:order val="0"/><c:spPr><a:ln w="19050"><a:solidFill><a:srgbClr val="112233"/></a:solidFill></a:ln>{line}</c:spPr><c:marker><c:symbol val="square"/><c:size val="5"/><c:spPr><a:solidFill><a:srgbClr val="208040"/></a:solidFill>{marker}</c:spPr></c:marker>{points}<c:val><c:numLit><c:ptCount val="3"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>3</c:v></c:pt><c:pt idx="2"><c:v>1</c:v></c:pt></c:numLit></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:lineChart><c:catAx><c:axId val="1"/><c:axPos val="b"/><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:min val="0"/><c:max val="4"/></c:scaling><c:axPos val="l"/><c:crossAx val="1"/></c:valAx></c:plotArea><c:legend><c:legendPos val="r"/></c:legend></c:chart></c:chartSpace>"#
    )
}
fn book() -> Spreadsheet {
    let mut book = Spreadsheet::new();
    book.options.theme = Some(r#"<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="Office"><a:accent2><a:srgbClr val="C0504D"/></a:accent2></a:clrScheme></a:themeElements></a:theme>"#.into());
    book
}
fn check(source: &str, colors: &[(&str, &str)], marker_effects: usize) {
    let book = book();
    let before = book.to_json();
    let svg = book.render_chart(0, source, [480., 288.], LIMIT).unwrap();
    let nodes = xml::parse(&svg, None, None).unwrap().nodes;
    let mut filters = Vec::new();
    elements(&nodes, "filter", &mut filters);
    assert_eq!(filters.len(), colors.len(), "{svg}");
    let mut ids = std::collections::BTreeSet::new();
    for (filter, (color, opacity)) in filters.iter().zip(colors) {
        assert!(ids.insert(attr(filter, "id").unwrap()));
        assert_eq!(attr(filter, "filterUnits"), Some("userSpaceOnUse"));
        assert_eq!(attr(filter, "color-interpolation-filters"), Some("sRGB"));
        assert!(attr(filter, "width").unwrap().parse::<f64>().unwrap() > 0.);
        assert!(attr(filter, "height").unwrap().parse::<f64>().unwrap() > 0.);
        let mut floods = Vec::new();
        elements(&filter.children, "feFlood", &mut floods);
        assert_eq!(floods.len(), 1);
        assert_eq!(attr(floods[0], "flood-color"), Some(*color));
        assert_eq!(attr(floods[0], "flood-opacity"), Some(*opacity));
        let mut blurs = Vec::new();
        elements(&filter.children, "feGaussianBlur", &mut blurs);
        assert_eq!(blurs.len(), 1);
        assert!(
            attr(blurs[0], "stdDeviation")
                .unwrap()
                .parse::<f64>()
                .unwrap()
                > 0.
        );
    }
    let mut groups = Vec::new();
    elements(&nodes, "g", &mut groups);
    let glowing: Vec<_> = groups
        .iter()
        .filter(|g| attr(g, "filter").is_some())
        .collect();
    assert_eq!(glowing.len(), colors.len());
    for g in &glowing {
        let reference = attr(g, "filter").unwrap();
        assert!(
            ids.contains(
                reference
                    .strip_prefix("url(#")
                    .unwrap()
                    .strip_suffix(')')
                    .unwrap()
            )
        );
        // Expanding filled stroke contours with round joins preserves the same
        // radial halo width on horizontal, vertical and diagonal edges.
        let mut paths = Vec::new();
        elements(&g.children, "path", &mut paths);
        assert!(!paths.is_empty());
        assert!(
            paths
                .iter()
                .all(|p| attr(p, "stroke-linejoin") == Some("round"))
        );
    }
    let marked = groups
        .iter()
        .filter(|g| attr(g, "data-marker").is_some())
        .filter(|g| {
            let mut nested = Vec::new();
            elements(&g.children, "g", &mut nested);
            nested.iter().any(|g| attr(g, "filter").is_some())
        })
        .count();
    assert_eq!(marked, marker_effects);
    assert!(
        groups
            .iter()
            .filter(|g| attr(g, "data-series").is_some())
            .all(|g| attr(g, "filter").is_none()),
        "Series glow must not blur the markers again"
    );
    assert_eq!(book.to_json(), before);
}
#[test]
fn series_and_marker_glows_resolve_theme_color_alpha_and_independent_shapes() {
    check(&chart(GLOW, GLOW, ""), &[("#EB2722", "0.400000"); 4], 3);
    check(&chart(GLOW, "", ""), &[("#EB2722", "0.400000")], 0);
    check(&chart("", GLOW, ""), &[("#EB2722", "0.400000"); 3], 3);
    // An absent middle point leaves two isolated markers, with no line or halo
    // connecting them across the gap.
    let gap = chart(GLOW, GLOW, "").replace(r#"<c:pt idx="1"><c:v>3</c:v></c:pt>"#, "");
    check(&gap, &[("#EB2722", "0.400000"); 2], 2);
}
#[test]
fn point_marker_effects_override_or_clear_the_inherited_marker_glow() {
    let points = r#"<c:dPt><c:idx val="0"/><c:marker><c:spPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></c:spPr></c:marker></c:dPt><c:dPt><c:idx val="1"/><c:marker><c:spPr><a:effectLst><a:glow rad="127000"><a:srgbClr val="0000FF"><a:alpha val="50000"/></a:srgbClr></a:glow></a:effectLst></c:spPr></c:marker></c:dPt><c:dPt><c:idx val="2"/><c:marker><c:spPr><a:effectLst/></c:spPr></c:marker></c:dPt>"#;
    check(
        &chart(GLOW, GLOW, points),
        &[
            ("#EB2722", "0.400000"),
            ("#EB2722", "0.400000"),
            ("#0000FF", "0.500000"),
        ],
        2,
    );
}
#[test]
fn absent_zero_and_transparent_glows_leave_the_existing_svg_unchanged() {
    let book = book();
    let before = book
        .render_chart(0, &chart("", "", ""), [480., 288.], LIMIT)
        .unwrap();
    for effect in [
        "<a:effectLst/>".to_owned(),
        GLOW.replace("63500", "0"),
        GLOW.replace("40000", "0"),
    ] {
        let source = chart(&effect, &effect, "");
        assert_eq!(
            book.render_chart(0, &source, [480., 288.], LIMIT).unwrap(),
            before
        );
    }
}
#[test]
fn malformed_and_excessive_glow_radii_fail_without_mutating_the_document() {
    let book = book();
    let before = book.to_json();
    for radius in ["-1", "NaN", "1e30"] {
        assert!(
            book.render_chart(
                0,
                &chart(&GLOW.replace("63500", radius), "", ""),
                [480., 288.],
                LIMIT
            )
            .is_err(),
            "{radius}"
        );
        assert_eq!(book.to_json(), before);
    }
}

#[test]
fn live_chart_glow_exports_to_pdf_without_changing_the_workbook() {
    let book = book();
    let before = book.to_json();
    let svg = book
        .render_chart(0, &chart(GLOW, GLOW, ""), [480., 288.], LIMIT)
        .unwrap();
    let pdf = safe_bash_rust::document::svg_pages_to_pdf([Ok(svg)], LIMIT).unwrap();
    assert!(pdf.starts_with(b"%PDF-"));
    assert_eq!(book.to_json(), before);
}
