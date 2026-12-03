use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::{codecs::parse_zip_archive, spreadsheet::rebase_pivot_format_areas};
const NS: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const LIMIT: usize = 64 * 1024 * 1024;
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
fn child<'a>(e: &'a Element, name: &str) -> &'a Element {
    children(e).find(|e| local(e) == name).unwrap()
}
fn attr<'a>(e: &'a Element, key: &str) -> Option<&'a str> {
    e.attrs
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}
fn pivot(body: &str) -> Vec<u8> {
    format!(r#"<pivotTableDefinition xmlns="{NS}" name="Current" cacheId="8">{body}</pivotTableDefinition>"#).into_bytes()
}
fn cache(fields: &str) -> Vec<u8> {
    format!(r#"<pivotCacheDefinition xmlns="{NS}" recordCount="3"><cacheSource type="worksheet"><worksheetSource ref="A1:B4" sheet="Current"/></cacheSource><cacheFields>{fields}</cacheFields></pivotCacheDefinition>"#).into_bytes()
}
fn field(items: &str) -> String {
    format!(r#"<cacheField name="Category"><sharedItems>{items}</sharedItems></cacheField>"#)
}
fn format(area: &str) -> String {
    format!(r#"<formats count="1"><format dxfId="2"><pivotArea {area}/></format></formats>"#)
}
fn reference(pivot: &[u8]) -> Element {
    child(
        child(child(child(&root(pivot), "formats"), "format"), "pivotArea"),
        "references",
    )
    .clone()
}
#[test]
fn original_closedxml_subtotal_scopes_survive_a_rebuilt_pivot() {
    // ClosedXML 057f5976, MIT. The source workbook is unchanged upstream data.
    let parts =
        parse_zip_archive(include_bytes!("fixtures/closedxml-pivot-subtotals.xlsx")).unwrap();
    let part = |name| {
        parts
            .iter()
            .find(|p| p.name == name)
            .unwrap()
            .content
            .as_slice()
    };
    let original = part("xl/pivotTables/pivotTable1.xml");
    let source = part("xl/pivotCache/pivotCacheDefinition1.xml");
    let target = pivot(
        "<location ref=\"D5:J20\"/><pivotFields count=\"7\"/><pivotTableStyleInfo showRowHeaders=\"1\"/><extLst/>",
    );
    let (output, result_cache) = rebase_pivot_format_areas(
        original,
        source,
        &target,
        source,
        &[
            Some(0),
            Some(1),
            Some(2),
            Some(3),
            Some(4),
            Some(5),
            Some(6),
        ],
        &[Some(0), Some(1)],
        LIMIT,
    )
    .unwrap();
    assert_eq!(children(child(&root(&output), "formats")).count(), 4);
    assert_eq!(attr(&root(&output), "name"), Some("Current"));
    assert_eq!(
        attr(child(&root(&output), "location"), "ref"),
        Some("D5:J20")
    );
    assert_eq!(result_cache, source);
    let output = root(&output);
    let names = children(&output).map(local).collect::<Vec<_>>();
    assert!(
        names.iter().position(|n| *n == "formats")
            < names.iter().position(|n| *n == "pivotTableStyleInfo")
    );
}
#[test]
fn cache_and_display_item_indexes_follow_typed_categories_after_reordering() {
    for cache_index in [false, true] {
        let old_index = if cache_index { 0 } else { 1 };
        let source = pivot(&format!(
            r#"<pivotFields><pivotField><items><item x="2"/><item x="0"/><item x="1"/></items></pivotField></pivotFields><formats><format dxfId="2"><pivotArea cacheIndex="{}"><references><reference field="0" count="1"><x v="{old_index}"/></reference></references></pivotArea></format></formats>"#,
            u8::from(cache_index)
        ));
        let old = cache(&field(r#"<s v="2"/><n v="2"/><b v="1"/>"#));
        let current = cache(&format!(
            "{}{}",
            field("<m/>"),
            field(r#"<n v="2"/><s v="2"/><b v="1"/>"#)
        ));
        let (out, unchanged) =
            rebase_pivot_format_areas(&source, &old, &pivot(""), &current, &[Some(1)], &[], LIMIT)
                .unwrap();
        let references = reference(&out);
        let r = children(&references).next().unwrap();
        assert_eq!(attr(r, "field"), Some("1"));
        assert_eq!(attr(child(r, "x"), "v"), Some("1"));
        assert_eq!(unchanged, current);
        assert_eq!(
            attr(
                child(child(child(&root(&out), "formats"), "format"), "pivotArea"),
                "cacheIndex"
            ),
            Some("1")
        );
    }
}
#[test]
fn only_explicitly_selected_missing_categories_are_added_to_the_new_cache() {
    let source = pivot(
        r#"<formats><format dxfId="2"><pivotArea cacheIndex="1"><references><reference field="0" count="2"><x v="0"/><x v="0"/></reference></references></pivotArea></format></formats>"#,
    );
    let old = cache(&field(
        r#"<s v="Authored category"/><s v="Deleted private data"/>"#,
    ));
    let current = cache(&field(r#"<s v="Current category"/>"#));
    let (out, new_cache) =
        rebase_pivot_format_areas(&source, &old, &pivot(""), &current, &[Some(0)], &[], LIMIT)
            .unwrap();
    let text = String::from_utf8(new_cache.clone()).unwrap();
    assert!(!text.contains("Deleted private data"));
    assert!(text.contains("Authored category"));
    assert_eq!(
        children(child(
            child(child(&root(&new_cache), "cacheFields"), "cacheField"),
            "sharedItems"
        ))
        .count(),
        2
    );
    let references = reference(&out);
    assert!(children(children(&references).next().unwrap()).all(|e| attr(e, "v") == Some("1")));
    assert_eq!(attr(&root(&new_cache), "recordCount"), Some("3"));
}
#[test]
fn deleted_fields_remove_their_scope_without_broadening_it() {
    let source = pivot(&format!("{}", format("field=\"0\" labelOnly=\"1\"")));
    let (out, _) = rebase_pivot_format_areas(
        &source,
        &cache(&field("")),
        &pivot(""),
        &cache(&field("")),
        &[None],
        &[],
        LIMIT,
    )
    .unwrap();
    assert!(!children(&root(&out)).any(|e| local(e) == "formats"));
}
#[test]
fn measure_selections_follow_reordered_measures() {
    let source = pivot(
        r#"<formats><format dxfId="2"><pivotArea><references><reference field="4294967294" count="1"><x v="0"/></reference></references></pivotArea></format></formats>"#,
    );
    let (out, _) = rebase_pivot_format_areas(
        &source,
        &cache(""),
        &pivot("<dataFields><dataField fld=\"0\"/><dataField fld=\"1\"/></dataFields>"),
        &cache(""),
        &[],
        &[Some(1), Some(0)],
        LIMIT,
    )
    .unwrap();
    assert_eq!(
        attr(child(children(&reference(&out)).next().unwrap(), "x"), "v"),
        Some("1")
    );
    assert!(
        rebase_pivot_format_areas(
            &source,
            &cache(""),
            &pivot("<dataFields><dataField/></dataFields>"),
            &cache(""),
            &[],
            &[Some(2)],
            LIMIT
        )
        .is_err()
    );
}
#[test]
fn malformed_or_unmapped_references_and_budget_exhaustion_are_errors() {
    for index in ["1", "bogus", "-1", "4294967296"] {
        let source = pivot(&format!(
            r#"<formats><format><pivotArea cacheIndex="1"><references><reference field="0"><x v="{index}"/></reference></references></pivotArea></format></formats>"#
        ));
        assert!(
            rebase_pivot_format_areas(
                &source,
                &cache(&field("<m/>")),
                &pivot(""),
                &cache(&field("<m/>")),
                &[Some(0)],
                &[],
                LIMIT
            )
            .is_err()
        );
    }
    let source = pivot(&format("field=\"2\""));
    assert!(
        rebase_pivot_format_areas(
            &source,
            &cache(""),
            &pivot(""),
            &cache(""),
            &[Some(0)],
            &[],
            LIMIT
        )
        .is_err()
    );
    assert!(
        rebase_pivot_format_areas(&source, &cache(""), &pivot(""), &cache(""), &[], &[], 4)
            .is_err()
    );
}

#[test]
fn positional_and_relative_selections_keep_positions_beside_value_selections() {
    // XLPivotReference.FieldItems: ByPosition is independent of CacheIndex.
    let source = pivot(
        r#"<formats><format dxfId="2"><pivotArea cacheIndex="1"><references><reference field="0" byPosition="1" relative="1"><x v="4294967295"/></reference><reference field="0"><x v="0"/></reference></references></pivotArea></format></formats>"#,
    );
    let old = cache(&field(r#"<s v="A"/><s v="B"/>"#));
    let current = cache(&field(r#"<s v="B"/><s v="A"/>"#));
    let (out, after) =
        rebase_pivot_format_areas(&source, &old, &pivot(""), &current, &[Some(0)], &[], LIMIT)
            .unwrap();
    let refs = reference(&out);
    let refs = children(&refs).collect::<Vec<_>>();
    assert_eq!(attr(child(refs[0], "x"), "v"), Some("4294967295"));
    assert_eq!(attr(refs[0], "relative"), Some("1"));
    assert_eq!(attr(child(refs[1], "x"), "v"), Some("1"));
    assert_eq!(after, current);
}
#[test]
fn grouped_selectors_use_group_items_and_numeric_spelling_is_not_identity() {
    let source = pivot(
        r#"<formats><format dxfId="2"><pivotArea cacheIndex="1"><references><reference field="0"><x v="0"/></reference></references></pivotArea></format></formats>"#,
    );
    let old = cache(
        r#"<cacheField><sharedItems><s v="Wrong"/></sharedItems><fieldGroup><groupItems><n v="2.00"/></groupItems></fieldGroup></cacheField>"#,
    );
    let current = cache(
        r#"<cacheField><sharedItems><s v="Wrong"/></sharedItems><fieldGroup><groupItems><s v="2"/><n v="2e0"/></groupItems></fieldGroup></cacheField>"#,
    );
    let (out, after) =
        rebase_pivot_format_areas(&source, &old, &pivot(""), &current, &[Some(0)], &[], LIMIT)
            .unwrap();
    assert_eq!(
        attr(child(children(&reference(&out)).next().unwrap(), "x"), "v"),
        Some("1")
    );
    assert_eq!(after, current);
}
#[test]
fn deleted_selector_does_not_leave_earlier_categories_in_the_cache() {
    let source = pivot(
        r#"<formats><format dxfId="2"><pivotArea cacheIndex="1"><references><reference field="0"><x v="0"/></reference><reference field="1"/></references></pivotArea></format></formats>"#,
    );
    let old = cache(&format!("{}{}", field(r#"<s v="Absent"/>"#), field("")));
    let current = cache(&field(""));
    let (out, after) = rebase_pivot_format_areas(
        &source,
        &old,
        &pivot(""),
        &current,
        &[Some(0), None],
        &[],
        LIMIT,
    )
    .unwrap();
    assert_eq!(after, current);
    assert!(!children(&root(&out)).any(|e| local(e) == "formats"));
}

#[test]
fn date_fraction_spelling_blank_and_error_items_keep_their_typed_identity() {
    let source = pivot(
        r#"<formats><format dxfId="2"><pivotArea cacheIndex="1"><references><reference field="0"><x v="0"/><x v="1"/><x v="2"/></reference></references></pivotArea></format></formats>"#,
    );
    let old = cache(&field(
        r##"<d v="2025-06-01T12:00:00"/><m/><e v="#REF!"/>"##,
    ));
    let current = cache(&field(
        r##"<s v="#REF!"/><e v="#REF!"/><m/><d v="2025-06-01T12:00:00.000000000"/>"##,
    ));
    let (out, after) =
        rebase_pivot_format_areas(&source, &old, &pivot(""), &current, &[Some(0)], &[], LIMIT)
            .unwrap();
    let refs = reference(&out);
    assert_eq!(
        children(children(&refs).next().unwrap())
            .map(|e| attr(e, "v").unwrap())
            .collect::<Vec<_>>(),
        ["3", "2", "1"]
    );
    assert_eq!(after, current);
}

#[test]
fn prefixed_strict_xml_retains_extension_namespaces_and_subtotal_flags() {
    let strict = "http://purl.oclc.org/ooxml/spreadsheetml/main";
    let source = format!(
        r#"<s:pivotTableDefinition xmlns:s="{strict}" xmlns:custom="urn:style"><s:formats><s:format dxfId="2"><s:pivotArea labelOnly="1" dataOnly="0"><s:references><s:reference field="0" defaultSubtotal="1"><s:extLst><custom:detail value="keep"/></s:extLst></s:reference></s:references></s:pivotArea></s:format></s:formats></s:pivotTableDefinition>"#
    );
    let (out, _) = rebase_pivot_format_areas(
        source.as_bytes(),
        &cache(&field("")),
        &pivot(""),
        &cache(&field("")),
        &[Some(0)],
        &[],
        LIMIT,
    )
    .unwrap();
    let refs = reference(&out);
    let r = children(&refs).next().unwrap();
    assert_eq!(attr(r, "defaultSubtotal"), Some("1"));
    assert_eq!(r.namespace, NS);
    assert_eq!(
        children(child(r, "extLst")).next().unwrap().namespace,
        "urn:style"
    );
}

#[test]
fn absent_formats_do_not_parse_unneeded_inputs_or_change_the_target() {
    let target = b"target stays byte identical";
    assert_eq!(
        rebase_pivot_format_areas(&pivot(""), b"", target, b"cache", &[], &[], LIMIT).unwrap(),
        (target.to_vec(), b"cache".to_vec())
    );
}

#[test]
fn already_formatted_targets_are_not_overwritten() {
    let source = pivot(&format("grandRow=\"1\""));
    assert!(
        rebase_pivot_format_areas(&source, &cache(""), &source, &cache(""), &[], &[], LIMIT)
            .is_err()
    );
}
