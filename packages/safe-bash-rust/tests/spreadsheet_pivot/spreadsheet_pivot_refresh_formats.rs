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
        parse_zip_archive(include_bytes!("../fixtures/closedxml-pivot-subtotals.xlsx")).unwrap();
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
    let source = pivot(&format("field=\"0\" labelOnly=\"1\""));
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

#[test]
fn original_closedxml_conditional_areas_survive_a_cache_refresh() {
    // ClosedXML 057f5976, MIT, unchanged Pivot_table_conditional_format.xlsx.
    let parts =
        parse_zip_archive(include_bytes!("../fixtures/closedxml-pivot-conditional.xlsx")).unwrap();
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
    let target = pivot("<dataFields><dataField fld=\"2\"/></dataFields><pivotTableStyleInfo/>");
    let (output, result_cache) = rebase_pivot_format_areas(
        original,
        source,
        &target,
        source,
        &[Some(0), Some(1), Some(2)],
        &[Some(0)],
        LIMIT,
    )
    .unwrap();
    let root = root(&output);
    let formats = child(&root, "conditionalFormats");
    assert_eq!(attr(formats, "count"), Some("1"));
    let format = child(formats, "conditionalFormat");
    assert_eq!(attr(format, "priority"), Some("1"));
    let areas = child(format, "pivotAreas");
    assert_eq!(attr(areas, "count"), Some("1"));
    let area = child(areas, "pivotArea");
    assert_eq!(attr(area, "cacheIndex"), Some("1"));
    assert_eq!(attr(area, "collapsedLevelsAreSubtotals"), Some("1"));
    assert_eq!(children(child(area, "references")).count(), 2);
    assert_eq!(result_cache, source);
    assert_eq!(
        children(&root).map(local).collect::<Vec<_>>(),
        ["dataFields", "conditionalFormats", "pivotTableStyleInfo"]
    );
}

fn conditional(priority: usize, areas: &str) -> String {
    format!(
        r#"<conditionalFormat priority="{priority}" scope="field" type="all"><pivotAreas>{areas}</pivotAreas></conditionalFormat>"#
    )
}
#[test]
fn mixed_format_kinds_share_field_category_and_measure_identities() {
    let source = pivot(&format!(
        r#"{}<conditionalFormats>{}</conditionalFormats>"#,
        format(r#"field="0" grandRow="1""#),
        conditional(
            7,
            r#"<pivotArea cacheIndex="1"><references><reference field="0" selected="0"><x v="0"/></reference></references></pivotArea><pivotArea><references><reference field="4294967294"><x v="0"/></reference></references></pivotArea>"#
        )
    ));
    let old = cache(&format!(
        "{}{}",
        field(r#"<s v="A"/><s v="B"/>"#),
        field("<m/>")
    ));
    let current = cache(&format!(
        "{}{}",
        field("<m/>"),
        field(r#"<s v="B"/><s v="A"/>"#)
    ));
    let target =
        pivot("<dataFields><dataField/><dataField/></dataFields><pivotTableStyleInfo/><extLst/>");
    let (output, after) = rebase_pivot_format_areas(
        &source,
        &old,
        &target,
        &current,
        &[Some(1), Some(0)],
        &[Some(1)],
        LIMIT,
    )
    .unwrap();
    let root = root(&output);
    assert_eq!(
        children(&root).map(local).collect::<Vec<_>>(),
        [
            "dataFields",
            "formats",
            "conditionalFormats",
            "pivotTableStyleInfo",
            "extLst"
        ]
    );
    assert_eq!(
        attr(
            child(child(child(&root, "formats"), "format"), "pivotArea"),
            "field"
        ),
        Some("1")
    );
    let formats = child(&root, "conditionalFormats");
    assert_eq!(attr(formats, "count"), Some("1"));
    let format = child(formats, "conditionalFormat");
    assert_eq!(attr(format, "priority"), Some("7"));
    assert_eq!(attr(format, "scope"), Some("field"));
    assert_eq!(attr(format, "type"), Some("all"));
    let areas = child(format, "pivotAreas");
    assert_eq!(attr(areas, "count"), Some("2"));
    let areas = children(areas).collect::<Vec<_>>();
    let category = child(child(areas[0], "references"), "reference");
    assert_eq!(attr(category, "field"), Some("1"));
    assert_eq!(attr(category, "selected"), Some("0"));
    assert_eq!(attr(child(category, "x"), "v"), Some("1"));
    let measure = child(child(areas[1], "references"), "reference");
    assert_eq!(attr(measure, "field"), Some("4294967294"));
    assert_eq!(attr(child(measure, "x"), "v"), Some("1"));
    assert_eq!(after, current);
}
#[test]
fn deleting_a_field_removes_only_its_conditional_areas_and_unused_categories() {
    let removed = r#"<pivotArea cacheIndex="1"><references><reference field="0"><x v="0"/></reference></references></pivotArea>"#;
    let kept = r#"<pivotArea cacheIndex="1"><references><reference field="1"><x v="0"/></reference></references></pivotArea>"#;
    let source = pivot(&format!(
        "<conditionalFormats>{}{}</conditionalFormats>",
        conditional(7, &format!("{removed}{kept}")),
        conditional(9, removed)
    ));
    let old = cache(&format!(
        "{}{}",
        field(r#"<s v="Deleted"/>"#),
        field(r#"<s v="Retained"/><s v="Unused"/>"#)
    ));
    let current = cache(&field(r#"<s v="Current"/>"#));
    let (output, after) = rebase_pivot_format_areas(
        &source,
        &old,
        &pivot(""),
        &current,
        &[None, Some(0)],
        &[],
        LIMIT,
    )
    .unwrap();
    let root = root(&output);
    let formats = child(&root, "conditionalFormats");
    assert_eq!(attr(formats, "count"), Some("1"));
    let format = child(formats, "conditionalFormat");
    assert_eq!(attr(format, "priority"), Some("7"));
    let areas = child(format, "pivotAreas");
    assert_eq!(attr(areas, "count"), Some("1"));
    let reference = child(child(child(areas, "pivotArea"), "references"), "reference");
    assert_eq!(attr(reference, "field"), Some("0"));
    assert_eq!(attr(child(reference, "x"), "v"), Some("1"));
    let after = String::from_utf8(after).unwrap();
    assert!(after.contains("Current") && after.contains("Retained"));
    assert!(!after.contains("Deleted") && !after.contains("Unused"));
}
#[test]
fn deleting_the_last_conditional_area_keeps_existing_differential_formats() {
    let source = pivot(&format!(
        "<conditionalFormats>{}</conditionalFormats>",
        conditional(
            1,
            r#"<pivotArea><references><reference field="4294967294"><x v="0"/></reference></references></pivotArea>"#
        )
    ));
    let target = pivot(&format(r#"grandRow="1""#));
    let cache = cache("");
    let (output, after) =
        rebase_pivot_format_areas(&source, &cache, &target, &cache, &[], &[None], LIMIT).unwrap();
    let root = root(&output);
    assert_eq!(children(&root).map(local).collect::<Vec<_>>(), ["formats"]);
    assert_eq!(
        attr(child(child(&root, "formats"), "format"), "dxfId"),
        Some("2")
    );
    assert_eq!(after, cache);
}
#[test]
fn conditional_scope_namespace_and_positional_metadata_survive() {
    let source = format!(
        r#"<p:pivotTableDefinition xmlns:p="{NS}" xmlns:x="urn:format-extension"><p:conditionalFormats count="1"><p:conditionalFormat priority="2" x:flag="keep"><p:pivotAreas count="1"><p:pivotArea type="normal"><p:references><p:reference field="0" byPosition="1" relative="1"><p:x v="4294967295"/></p:reference></p:references></p:pivotArea></p:pivotAreas></p:conditionalFormat></p:conditionalFormats></p:pivotTableDefinition>"#
    );
    let cache = cache(&field("<m/>"));
    let (output, after) = rebase_pivot_format_areas(
        source.as_bytes(),
        &cache,
        &pivot(""),
        &cache,
        &[Some(0)],
        &[],
        LIMIT,
    )
    .unwrap();
    let root = root(&output);
    let format = child(child(&root, "conditionalFormats"), "conditionalFormat");
    assert_eq!(attr(format, "x:flag"), Some("keep"));
    let reference = child(
        child(
            child(child(format, "pivotAreas"), "pivotArea"),
            "references",
        ),
        "reference",
    );
    assert_eq!(attr(reference, "byPosition"), Some("1"));
    assert_eq!(attr(reference, "relative"), Some("1"));
    assert_eq!(attr(child(reference, "x"), "v"), Some("4294967295"));
    assert!(
        String::from_utf8(output)
            .unwrap()
            .contains("xmlns:x=\"urn:format-extension\"")
    );
    assert_eq!(after, cache);
}
#[test]
fn malformed_conditional_areas_and_existing_targets_fail_explicitly() {
    let cache = cache("");
    for format in [
        r#"<conditionalFormat/>"#,
        r#"<conditionalFormat priority="0"><pivotAreas><pivotArea/></pivotAreas></conditionalFormat>"#,
        r#"<conditionalFormat priority="1"/>"#,
        r#"<conditionalFormat priority="1"><pivotAreas><other/></pivotAreas></conditionalFormat>"#,
    ] {
        let source = pivot(&format!(
            "<conditionalFormats>{format}</conditionalFormats>"
        ));
        assert!(
            rebase_pivot_format_areas(&source, &cache, &pivot(""), &cache, &[], &[], LIMIT)
                .is_err()
        );
    }
    let source = pivot(&format!(
        "<conditionalFormats>{}</conditionalFormats>",
        conditional(1, "<pivotArea/>")
    ));
    assert!(rebase_pivot_format_areas(&source, &cache, &source, &cache, &[], &[], LIMIT).is_err());
    assert!(rebase_pivot_format_areas(&source, &cache, &pivot(""), &cache, &[], &[], 4).is_err());
}

// Formulon e49de9e5, tests/unit/pivot/pivot_format_remap_test.cpp (Apache-2.0):
// ChartPointOnAMissingItemStays, ChartPointOnADeletedFieldIsRemoved and
// ChartFormatsOnADeletedDataFieldGoWithoutRenumbering. Chart format IDs are
// chart-owned identities; only the field/item selectors change on refresh.
#[test]
fn chart_format_ids_survive_member_and_measure_remapping() {
    let source = pivot(
        r#"<pivotFields><pivotField><items><item x="0"/></items></pivotField></pivotFields>
        <chartFormats count="3"><chartFormat chart="0" format="0" series="1"><pivotArea><references><reference field="4294967294"><x v="0"/></reference></references></pivotArea></chartFormat>
        <chartFormat chart="0" format="1" series="1"><pivotArea><references><reference field="4294967294"><x v="1"/></reference></references></pivotArea></chartFormat>
        <chartFormat chart="0" format="2" series="0"><pivotArea><references><reference field="4294967294"><x v="0"/></reference><reference field="0"><x v="0"/></reference></references></pivotArea></chartFormat></chartFormats>"#,
    );
    let old = cache(&field(r#"<s v="B"/><s v="C"/><s v="D"/>"#));
    let current = cache(&field(r#"<s v="C"/><s v="D"/>"#));
    for (fields, measures, expected) in [
        (vec![Some(0)], vec![Some(1), Some(0)], vec!["0", "1", "2"]),
        (vec![None], vec![Some(0), Some(1)], vec!["0", "1"]),
        (vec![Some(0)], vec![None, Some(0)], vec!["1"]),
        (vec![Some(0)], vec![None, None], vec![]),
    ] {
        let target = pivot(
            "<dataFields><dataField/><dataField/></dataFields><pivotTableStyleInfo/><extLst/>",
        );
        let (output, after) =
            rebase_pivot_format_areas(&source, &old, &target, &current, &fields, &measures, LIMIT)
                .unwrap();
        let output = root(&output);
        let formats = children(&output).find(|e| local(e) == "chartFormats");
        if expected.is_empty() {
            assert!(formats.is_none());
            assert_eq!(after, current);
            continue;
        }
        let formats = formats.expect("Chart formats must survive a pivot cache refresh");
        assert_eq!(
            attr(formats, "count"),
            Some(expected.len().to_string().as_str())
        );
        assert_eq!(
            children(formats)
                .map(|e| attr(e, "format").unwrap())
                .collect::<Vec<_>>(),
            expected
        );
        let names = children(&output).map(local).collect::<Vec<_>>();
        assert_eq!(
            names,
            [
                "dataFields",
                "chartFormats",
                "pivotTableStyleInfo",
                "extLst"
            ]
        );
        for format in children(formats) {
            assert_eq!(attr(format, "chart"), Some("0"));
            let index = attr(format, "format").unwrap().parse::<usize>().unwrap();
            assert_eq!(
                attr(format, "series"),
                Some(if index == 2 { "0" } else { "1" })
            );
            let area = child(format, "pivotArea");
            assert_eq!(attr(area, "cacheIndex"), Some("1"));
            let refs = children(child(area, "references")).collect::<Vec<_>>();
            let measure = measures[usize::from(index == 1)].unwrap().to_string();
            assert_eq!(attr(child(refs[0], "x"), "v"), Some(measure.as_str()));
            if index == 2 {
                assert_eq!(attr(child(refs[1], "x"), "v"), Some("2"));
                let after = root(&after);
                let items = child(
                    child(child(&after, "cacheFields"), "cacheField"),
                    "sharedItems",
                );
                assert_eq!(attr(children(items).nth(2).unwrap(), "v"), Some("B"));
            }
        }
    }
}

#[test]
fn chart_formats_reject_malformed_areas_and_existing_targets() {
    let cache = cache("");
    for body in [
        "<format><pivotArea/></format>",
        "<chartFormat/>",
        "<chartFormat><pivotArea/></chartFormat>",
        "<chartFormat chart=\"0\" format=\"-1\"><pivotArea/></chartFormat>",
        "<chartFormat chart=\"0\" format=\"1\" series=\"maybe\"><pivotArea/></chartFormat>",
    ] {
        let source = pivot(&format!("<chartFormats>{body}</chartFormats>"));
        assert!(
            rebase_pivot_format_areas(&source, &cache, &pivot(""), &cache, &[], &[], LIMIT)
                .is_err()
        );
    }
    let source = pivot(
        "<chartFormats><chartFormat chart=\"0\" format=\"1\"><pivotArea/></chartFormat></chartFormats>",
    );
    assert!(rebase_pivot_format_areas(&source, &cache, &source, &cache, &[], &[], LIMIT).is_err());
    assert!(rebase_pivot_format_areas(&source, &cache, &pivot(""), &cache, &[], &[], 4).is_err());
}

#[test]
fn original_formulon_chart_formats_follow_reordered_values() {
    // Unchanged Formulon e49de9e5 (Apache-2.0), xlsb_parity/pivot/chart_formats.xlsx.
    let parts =
        parse_zip_archive(include_bytes!("../fixtures/formulon-pivot-chart-formats.xlsx")).unwrap();
    let part = |name| {
        parts
            .iter()
            .find(|p| p.name == name)
            .unwrap()
            .content
            .as_slice()
    };
    let source = part("xl/pivotTables/pivotTable1.xml");
    let cache = part("xl/pivotCache/pivotCacheDefinition1.xml");
    let (output, after) = rebase_pivot_format_areas(source, cache,
        &pivot("<dataFields><dataField fld=\"4\"/><dataField fld=\"3\"/></dataFields><pivotTableStyleInfo/>"),
        cache, &[Some(0),Some(1),Some(2),Some(3),Some(4)], &[Some(1),Some(0)], LIMIT).unwrap();
    assert_eq!(after, cache);
    let output = root(&output);
    let formats = child(&output, "chartFormats");
    assert_eq!(attr(formats, "count"), Some("2"));
    for (i, format) in children(formats).enumerate() {
        assert_eq!(attr(format, "chart"), Some("0"));
        assert_eq!(attr(format, "format"), Some(i.to_string().as_str()));
        assert_eq!(attr(format, "series"), Some("1"));
        let area = child(format, "pivotArea");
        assert_eq!(attr(area, "type"), Some("data"));
        assert_eq!(attr(area, "outline"), Some("0"));
        assert_eq!(attr(area, "fieldPosition"), Some("0"));
        let reference = child(child(area, "references"), "reference");
        assert_eq!(attr(reference, "selected"), Some("0"));
        assert_eq!(
            attr(child(reference, "x"), "v"),
            Some((1 - i).to_string().as_str())
        );
    }
}
