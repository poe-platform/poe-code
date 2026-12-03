use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::spreadsheet::Spreadsheet;

const LIMIT: usize = 64 * 1024 * 1024;

fn chart(markers: [&str; 3]) -> String {
    // Same identities and order as PhpSpreadsheet 32readwriteLineChart4.xlsx.
    // Excel Online renders Actual=triangle, Budget=diamond, Forecast=square.
    let mut series = String::new();
    for ((identity, name), marker) in [(2, "Actual"), (0, "Budget"), (1, "Forecast")]
        .into_iter()
        .zip(markers)
    {
        let order = match identity {
            2 => 0,
            0 => 1,
            _ => 2,
        };
        series.push_str(&format!(r#"<c:ser><c:idx val="{identity}"/><c:order val="{order}"/><c:tx><c:v>{name}</c:v></c:tx>{marker}<c:val><c:numLit><c:ptCount val="3"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>3</c:v></c:pt><c:pt idx="2"><c:v>2</c:v></c:pt></c:numLit></c:val></c:ser>"#));
    }
    format!(
        r#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:lineChart>{series}<c:marker val="1"/><c:axId val="1"/><c:axId val="2"/></c:lineChart><c:catAx><c:axId val="1"/><c:axPos val="b"/><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:axPos val="l"/><c:crossAx val="1"/></c:valAx></c:plotArea><c:legend><c:legendPos val="r"/></c:legend></c:chart></c:chartSpace>"#
    )
}

fn attr<'a>(e: &'a Element, key: &str) -> Option<&'a str> {
    e.attrs
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}
fn markers(nodes: &[Node]) -> Vec<String> {
    let mut result = Vec::new();
    for node in nodes {
        if let Node::Element(e) = node {
            if let Some(symbol) = attr(e, "data-marker") {
                result.push(symbol.into());
            }
            result.extend(markers(&e.children));
        }
    }
    result
}
fn render(source: &str) -> Vec<Node> {
    let book = Spreadsheet::new();
    let before = book.to_json();
    let svg = book.render_chart(0, source, [480., 288.], LIMIT).unwrap();
    assert_eq!(book.to_json(), before);
    xml::parse(&svg, None, None).unwrap().nodes
}
fn series_markers(nodes: &[Node]) -> Vec<Vec<String>> {
    let mut result = Vec::new();
    for node in nodes {
        if let Node::Element(e) = node {
            if attr(e, "data-series").is_some() {
                result.push(markers(&e.children));
            } else {
                result.extend(series_markers(&e.children));
            }
        }
    }
    result
}

#[test]
fn automatic_shapes_follow_series_identity_instead_of_display_order() {
    for marker in [
        "",
        "<c:marker/>",
        r#"<c:marker><c:symbol val="auto"/></c:marker>"#,
    ] {
        assert_eq!(
            series_markers(&render(&chart([marker; 3]))),
            [
                vec!["triangle-up"; 3],
                vec!["diamond"; 3],
                vec!["square"; 3]
            ]
        );
    }
}

#[test]
fn explicit_series_and_point_symbols_override_the_automatic_shape() {
    let source = chart([
        r#"<c:marker><c:symbol val="circle"/></c:marker>"#,
        r#"<c:marker><c:symbol val="square"/></c:marker><c:dPt><c:idx val="0"/><c:marker><c:symbol val="diamond"/></c:marker></c:dPt><c:dPt><c:idx val="1"/><c:marker><c:symbol val="none"/></c:marker></c:dPt>"#,
        r#"<c:marker><c:symbol val="none"/></c:marker>"#,
    ]);
    assert_eq!(
        series_markers(&render(&source)),
        [vec!["circle"; 3], vec!["diamond", "square"], vec![]]
    );
}
