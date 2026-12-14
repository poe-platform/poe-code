// Real styles: ClosedXML 057f5976 (MIT, LICENSE.ClosedXML) and the retained
// LibreOffice pivot fixture corpus (MPL-2.0, LICENSE.LibreOffice).
use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::{codecs::parse_zip_archive, spreadsheet::merge_pivot_formats};
const LIMIT: usize = 64 * 1024 * 1024;
const NS: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
fn root(bytes: &[u8]) -> Element {
    xml::parse(std::str::from_utf8(bytes).unwrap(), None, None)
        .unwrap()
        .nodes
        .into_iter()
        .find_map(|n| {
            if let Node::Element(e) = n {
                Some(e)
            } else {
                None
            }
        })
        .unwrap()
}
fn elements(e: &Element) -> impl Iterator<Item = &Element> {
    e.children.iter().filter_map(|n| {
        if let Node::Element(e) = n {
            Some(e)
        } else {
            None
        }
    })
}
fn local(e: &Element) -> &str {
    e.tag.rsplit(':').next().unwrap()
}
fn attr<'a>(e: &'a Element, name: &str) -> Option<&'a str> {
    e.attrs
        .iter()
        .find(|(k, _)| k == name)
        .map(|(_, v)| v.as_str())
}
fn normalize(e: &Element) -> String {
    let attrs = e
        .attrs
        .iter()
        .filter(|(k, _)| {
            !matches!(k.as_str(), "dxfId" | "numFmtId" | "xmlns") && !k.starts_with("xmlns:")
        })
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>();
    format!(
        "{}:{attrs:?}:{:?}",
        local(e),
        elements(e).map(normalize).collect::<Vec<_>>()
    )
}
fn resolved(pivot: &[u8], styles: &[u8]) -> Vec<(String, String)> {
    let pivot = root(pivot);
    let styles = root(styles);
    let formats = elements(&pivot).find(|e| local(e) == "formats").unwrap();
    let dxfs = elements(&styles).find(|e| local(e) == "dxfs").unwrap();
    let all = elements(dxfs).collect::<Vec<_>>();
    assert_eq!(
        attr(dxfs, "count").unwrap().parse::<usize>().unwrap(),
        all.len()
    );
    elements(formats)
        .map(|f| {
            (
                normalize(f),
                normalize(all[attr(f, "dxfId").unwrap().parse::<usize>().unwrap()]),
            )
        })
        .collect()
}
#[test]
fn closedxml_subtotal_styles_keep_their_area_selectors_and_appearances() {
    for (input, count) in [
        (
            include_bytes!("../fixtures/closedxml-pivot-subtotals.xlsx").as_slice(),
            4,
        ),
        (
            include_bytes!("../fixtures/libreoffice-pivot-two-column-fields.xlsx").as_slice(),
            6,
        ),
        (
            include_bytes!("../fixtures/libreoffice-pivot-values-rows.xlsx").as_slice(),
            2,
        ),
    ] {
        let parts = parse_zip_archive(input).unwrap();
        let part = |name| {
            parts
                .iter()
                .find(|p| p.name == name)
                .unwrap()
                .content
                .as_slice()
        };
        let pivot = part("xl/pivotTables/pivotTable1.xml");
        let styles = part("xl/styles.xml");
        let before = resolved(pivot, styles);
        assert_eq!(before.len(), count);
        for target in [
            format!(r#"<styleSheet xmlns="{NS}"><cellStyles/><tableStyles/></styleSheet>"#),
            format!(
                r#"<styleSheet xmlns="{NS}"><dxfs count="1"><dxf><font><strike/></font></dxf></dxfs><tableStyles/></styleSheet>"#
            ),
        ] {
            let (after, output) =
                merge_pivot_formats(pivot, styles, target.as_bytes(), LIMIT).unwrap();
            assert_eq!(resolved(&after, &output), before);
            let root = root(&output);
            let children = elements(&root).map(local).collect::<Vec<_>>();
            assert!(
                children.iter().position(|s| *s == "dxfs")
                    < children.iter().position(|s| *s == "tableStyles")
            );
        }
    }
}
#[test]
fn shared_references_append_once_and_custom_number_format_ids_do_not_collide() {
    let pivot = format!(
        r#"<pivotTableDefinition xmlns="{NS}"><formats count="2"><format dxfId="0"/><format dxfId="0"/></formats></pivotTableDefinition>"#
    );
    let source = format!(
        r#"<styleSheet xmlns="{NS}"><dxfs count="1"><dxf><numFmt numFmtId="164" formatCode="0.000"/><font><b/></font></dxf></dxfs></styleSheet>"#
    );
    let target = format!(
        r#"<styleSheet xmlns="{NS}"><numFmts count="1"><numFmt numFmtId="164" formatCode="0%"/></numFmts><dxfs count="1"><dxf><numFmt numFmtId="175" formatCode="0.00"/></dxf></dxfs></styleSheet>"#
    );
    let (pivot, output) = merge_pivot_formats(
        pivot.as_bytes(),
        source.as_bytes(),
        target.as_bytes(),
        LIMIT,
    )
    .unwrap();
    let root = root(&output);
    let dxfs = elements(&root).find(|e| local(e) == "dxfs").unwrap();
    assert_eq!(attr(dxfs, "count"), Some("2"));
    let added = elements(dxfs).nth(1).unwrap();
    assert_eq!(
        attr(elements(added).next().unwrap(), "numFmtId"),
        Some("176")
    );
    assert_eq!(
        attr(elements(added).next().unwrap(), "formatCode"),
        Some("0.000")
    );
    assert_eq!(
        String::from_utf8(pivot)
            .unwrap()
            .matches("dxfId=\"1\"")
            .count(),
        2
    );
}
#[test]
fn inherited_prefixes_and_referenced_number_formats_survive_the_move() {
    let pivot = format!(
        r#"<s:pivotTableDefinition xmlns:s="{NS}"><s:formats><s:format dxfId="0"/></s:formats></s:pivotTableDefinition>"#
    );
    let source = format!(
        r#"<s:styleSheet xmlns:s="{NS}" xmlns:ext="urn:custom"><s:numFmts><s:numFmt numFmtId="199" formatCode="0.0000"/></s:numFmts><s:dxfs><s:dxf><s:numFmt numFmtId="199"/><s:font><ext:detail value="retained"/></s:font></s:dxf></s:dxfs></s:styleSheet>"#
    );
    let target = format!(r#"<styleSheet xmlns="{NS}"/>"#);
    let (after, styles) = merge_pivot_formats(
        pivot.as_bytes(),
        source.as_bytes(),
        target.as_bytes(),
        LIMIT,
    )
    .unwrap();
    assert_eq!(after, pivot.as_bytes());
    let parsed = root(&styles);
    let dxfs = elements(&parsed).next().unwrap();
    let dxf = elements(dxfs).next().unwrap();
    assert_eq!(dxf.namespace, NS);
    let format = elements(dxf).next().unwrap();
    assert_eq!(attr(format, "formatCode"), Some("0.0000"));
    let font = elements(dxf).nth(1).unwrap();
    assert_eq!(elements(font).next().unwrap().namespace, "urn:custom");
}
#[test]
fn absent_formats_are_a_byte_identical_no_op() {
    let pivot = format!(r#"<pivotTableDefinition xmlns="{NS}"/>"#);
    let target = b"unused";
    assert_eq!(
        merge_pivot_formats(pivot.as_bytes(), b"", target, LIMIT).unwrap(),
        (pivot.into_bytes(), target.to_vec())
    );
}
#[test]
fn malformed_references_and_resource_exhaustion_fail() {
    let source = format!(r#"<styleSheet xmlns="{NS}"><dxfs><dxf/></dxfs></styleSheet>"#);
    for value in ["-1", "1", "4294967296", "invalid"] {
        let pivot = format!(
            r#"<pivotTableDefinition xmlns="{NS}"><formats><format dxfId="{value}"/></formats></pivotTableDefinition>"#
        );
        assert!(
            merge_pivot_formats(
                pivot.as_bytes(),
                source.as_bytes(),
                source.as_bytes(),
                LIMIT
            )
            .is_err()
        );
    }
    let pivot = format!(
        r#"<pivotTableDefinition xmlns="{NS}"><formats><format dxfId="0"/></formats></pivotTableDefinition>"#
    );
    assert!(
        merge_pivot_formats(pivot.as_bytes(), source.as_bytes(), source.as_bytes(), 16).is_err()
    );
}
