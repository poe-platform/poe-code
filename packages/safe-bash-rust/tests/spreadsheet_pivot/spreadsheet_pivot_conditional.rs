use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::{
    codecs::parse_zip_archive, spreadsheet::remap_pivot_conditional_formats,
};
const LIMIT: usize = 16 * 1024 * 1024;
const NS: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
// ClosedXML 057f5976, MIT (LICENSE.ClosedXML):
// Resource/Other/PivotTable/Save/Pivot_table_conditional_format.xlsx.
const INPUT: &[u8] = include_bytes!("../fixtures/closedxml-pivot-conditional.xlsx");
fn part(name: &str) -> Vec<u8> {
    parse_zip_archive(INPUT)
        .unwrap()
        .into_iter()
        .find(|p| p.name == name)
        .unwrap()
        .content
}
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
fn children(e: &Element) -> impl Iterator<Item = &Element> {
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
fn attr<'a>(e: &'a Element, k: &str) -> Option<&'a str> {
    e.attrs
        .iter()
        .find(|(n, _)| n == k)
        .map(|(_, v)| v.as_str())
}
#[test]
fn closedxml_scopes_follow_reordered_rules_and_deleted_rules_leave_no_links() {
    let pivot = part("xl/pivotTables/pivotTable1.xml");
    let original = root(&pivot);
    let source = children(&original)
        .find(|e| local(e) == "conditionalFormats")
        .unwrap();
    let source_area = children(children(source).next().unwrap())
        .next()
        .unwrap()
        .clone();
    let sheet = String::from_utf8(part("xl/worksheets/sheet1.xml"))
        .unwrap()
        .replace("priority=\"1\"", "priority=\"7\"")
        .replace("pivot=\"1\"", "");
    let (output, sheet) =
        remap_pivot_conditional_formats(&pivot, sheet.as_bytes(), &[(1, 7)], LIMIT).unwrap();
    let output = root(&output);
    let formats = children(&output)
        .find(|e| local(e) == "conditionalFormats")
        .unwrap();
    assert_eq!(attr(formats, "count"), Some("1"));
    let format = children(formats).next().unwrap();
    assert_eq!(attr(format, "priority"), Some("7"));
    assert_eq!(
        format!("{:?}", children(format).next().unwrap()),
        format!("{:?}", source_area)
    );
    let sheet = root(&sheet);
    assert_eq!(
        attr(
            children(&sheet)
                .find(|e| local(e) == "conditionalFormatting")
                .unwrap(),
            "pivot"
        ),
        Some("1")
    );
    let (output, _) = remap_pivot_conditional_formats(
        &pivot,
        b"<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"/>",
        &[],
        LIMIT,
    )
    .unwrap();
    assert!(!children(&root(&output)).any(|e| local(e) == "conditionalFormats"));
}
#[test]
fn only_linked_rules_gain_the_pivot_marker_when_a_group_has_multiple_rules() {
    let sheet = format!(
        r#"<worksheet xmlns="{NS}"><conditionalFormatting sqref="G2:G3"><cfRule type="expression" priority="2"><formula>1</formula></cfRule><cfRule type="expression" priority="7"><formula>2</formula></cfRule></conditionalFormatting></worksheet>"#
    );
    let (_, sheet) = remap_pivot_conditional_formats(
        &part("xl/pivotTables/pivotTable1.xml"),
        sheet.as_bytes(),
        &[(1, 7)],
        LIMIT,
    )
    .unwrap();
    let sheet = root(&sheet);
    let groups = children(&sheet).collect::<Vec<_>>();
    assert_eq!(groups.len(), 2);
    for group in groups {
        assert_eq!(attr(group, "sqref"), Some("G2:G3"));
        assert_eq!(children(group).count(), 1);
        let priority = attr(children(group).next().unwrap(), "priority").unwrap();
        assert_eq!(
            attr(group, "pivot"),
            if priority == "7" { Some("1") } else { None }
        );
    }
}
#[test]
fn malformed_or_ambiguous_links_and_budgets_fail() {
    let p = part("xl/pivotTables/pivotTable1.xml");
    let s = part("xl/worksheets/sheet1.xml");
    for mapping in [
        vec![(1, 0)],
        vec![(0, 1)],
        vec![(1, 1), (1, 2)],
        vec![(1, 3)],
    ] {
        assert!(remap_pivot_conditional_formats(&p, &s, &mapping, LIMIT).is_err());
    }
    assert!(remap_pivot_conditional_formats(&p, &s, &[(1, 1)], 1).is_err());
    let duplicate=String::from_utf8(s.clone()).unwrap().replace("</worksheet>",r#"<conditionalFormatting sqref="J2"><cfRule type="expression" priority="1"><formula>1</formula></cfRule></conditionalFormatting></worksheet>"#);
    assert!(remap_pivot_conditional_formats(&p, duplicate.as_bytes(), &[(1, 1)], LIMIT).is_err());
}
