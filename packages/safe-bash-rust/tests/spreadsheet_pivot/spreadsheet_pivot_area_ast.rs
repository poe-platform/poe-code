use safe_bash_rust::commands::{
    codecs::parse_zip_archive,
    spreadsheet::{PivotAreaItem, Value, parse_pivot_conditional_scopes},
};
const LIMIT: usize = 16 * 1024 * 1024;
const NS: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

#[test]
fn closedxml_conditional_area_resolves_display_indexes_to_typed_categories() {
    // ClosedXML 057f5976 (MIT), Pivot_table_conditional_format.xlsx, unchanged.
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
    let rules = parse_pivot_conditional_scopes(
        part("xl/pivotTables/pivotTable1.xml"),
        part("xl/pivotCache/pivotCacheDefinition1.xml"),
        false,
        LIMIT,
    )
    .unwrap();
    assert_eq!(rules.len(), 1);
    assert_eq!(rules[0].priority, 1);
    let area = &rules[0].areas[0];
    assert_eq!(area.kind, "data");
    assert!(area.data_only && !area.label_only);
    assert_eq!(area.references[0].items, vec![PivotAreaItem::Index(0)]);
    assert!(!area.references[0].selected);
    assert_eq!(
        area.references[1].items,
        vec![
            PivotAreaItem::Value(Value::Text("Cake".into())),
            PivotAreaItem::Value(Value::Text("Pie".into()))
        ]
    );
}

fn parse(
    area: &str,
    items: &str,
    date1904: bool,
) -> Result<Vec<safe_bash_rust::commands::spreadsheet::PivotConditionalScope>, String> {
    let pivot = format!(
        r#"<pivotTableDefinition xmlns="{NS}"><conditionalFormats count="1"><conditionalFormat priority="7"><pivotAreas count="1">{area}</pivotAreas></conditionalFormat></conditionalFormats></pivotTableDefinition>"#
    );
    let cache = format!(
        r#"<pivotCacheDefinition xmlns="{NS}"><cacheFields count="1"><cacheField name="Category"><sharedItems>{items}</sharedItems></cacheField></cacheFields></pivotCacheDefinition>"#
    );
    parse_pivot_conditional_scopes(pivot.as_bytes(), cache.as_bytes(), date1904, LIMIT)
}

#[test]
fn cache_items_keep_types_escaped_text_dates_and_blank_values() {
    let area = r#"<pivotArea cacheIndex="1"><references count="1"><reference field="0" count="6"><x v="0"/><x v="1"/><x v="2"/><x v="3"/><x v="4"/><x v="5"/></reference></references></pivotArea>"#;
    let values =
        r##"<s v="_x0041_"/><n v="1"/><b v="true"/><e v="#N/A"/><m/><d v="1904-01-01T00:00:00"/>"##;
    for date1904 in [false, true] {
        let scopes = parse(area, values, date1904).unwrap();
        assert_eq!(
            scopes[0].areas[0].references[0].items,
            vec![
                PivotAreaItem::Value(Value::Text("A".into())),
                PivotAreaItem::Value(Value::Number(1.)),
                PivotAreaItem::Value(Value::Bool(true)),
                PivotAreaItem::Value(Value::Error("#N/A".into())),
                PivotAreaItem::Value(Value::Empty),
                PivotAreaItem::Value(Value::Number(if date1904 { 0. } else { 1462. }))
            ]
        );
    }
}

#[test]
fn positional_selectors_and_subtotals_retain_their_authored_semantics() {
    let area = r#"<pivotArea type="normal" dataOnly="0" labelOnly="1" grandRow="1" grandCol="1" axis="axisRow" fieldPosition="2" field="0" offset="B2:D5" collapsedLevelsAreSubtotals="1"><references count="1"><reference field="0" byPosition="1" relative="1" selected="0" sumSubtotal="1" avgSubtotal="1"><x v="3"/></reference></references></pivotArea>"#;
    let scopes = parse(area, "", false).unwrap();
    let a = &scopes[0].areas[0];
    assert!(
        !a.data_only
            && a.label_only
            && a.grand_row
            && a.grand_column
            && a.collapsed_levels_are_subtotals
    );
    assert_eq!(a.axis.as_deref(), Some("axisRow"));
    assert_eq!(a.field_position, Some(2));
    assert_eq!(a.field, Some(0));
    assert_eq!(a.offset, Some([1, 1, 4, 3]));
    let r = &a.references[0];
    assert!(r.by_position && r.relative && !r.selected);
    assert_eq!(r.items, [PivotAreaItem::Index(3)]);
    assert_eq!(r.subtotals, ["sum", "average"]);
}

#[test]
fn malformed_indexes_counts_flags_and_exhausted_budgets_fail_without_partial_scopes() {
    for area in [
        r#"<pivotArea cacheIndex="invalid"/>"#,
        r#"<pivotArea><references count="2"><reference field="0"/></references></pivotArea>"#,
        r#"<pivotArea cacheIndex="1"><references><reference field="0"><x v="9"/></reference></references></pivotArea>"#,
        r#"<pivotArea cacheIndex="1"><references><reference field="0" count="2"><x v="0"/></reference></references></pivotArea>"#,
        r#"<pivotArea offset="A1 B2"/>"#,
    ] {
        assert!(parse(area, r#"<s v="A"/>"#, false).is_err(), "{area}");
    }
    assert!(parse_pivot_conditional_scopes(b"<pivotTableDefinition/>", b"", false, 1).is_err());
}

#[test]
fn grouped_items_override_physical_cache_values_and_display_order_is_resolved() {
    let source = format!(
        r#"<pivotTableDefinition xmlns="{NS}"><pivotFields><pivotField><items><item x="1"/><item x="0"/></items></pivotField></pivotFields><conditionalFormats count="1"><conditionalFormat priority="2" scope="field" type="data"><pivotAreas count="2"><pivotArea><references><reference field="0"><x v="0"/></reference></references></pivotArea><pivotArea cacheIndex="1"><references><reference field="0"><x v="0"/></reference></references></pivotArea></pivotAreas></conditionalFormat></conditionalFormats></pivotTableDefinition>"#
    );
    let cache = format!(
        r#"<pivotCacheDefinition xmlns="{NS}"><cacheFields><cacheField><sharedItems><s v="Original"/></sharedItems><fieldGroup><groupItems><s v="First group"/><s v="Second group"/></groupItems></fieldGroup></cacheField></cacheFields></pivotCacheDefinition>"#
    );
    let scopes =
        parse_pivot_conditional_scopes(source.as_bytes(), cache.as_bytes(), false, LIMIT).unwrap();
    assert_eq!(scopes[0].scope, "field");
    assert_eq!(scopes[0].rule_type, "data");
    assert_eq!(
        scopes[0].areas[0].references[0].items,
        [PivotAreaItem::Value(Value::Text("Second group".into()))]
    );
    assert_eq!(
        scopes[0].areas[1].references[0].items,
        [PivotAreaItem::Value(Value::Text("First group".into()))]
    );
}

#[test]
fn strict_namespaces_and_measure_sentinel_do_not_change_meaning() {
    let ns = "http://purl.oclc.org/ooxml/spreadsheetml/main";
    let source = format!(
        r#"<p:pivotTableDefinition xmlns:p="{ns}"><p:conditionalFormats count="1"><p:conditionalFormat priority="1"><p:pivotAreas count="1"><p:pivotArea field="-2"><p:references count="1"><p:reference field="-2"><p:x v="4"/></p:reference></p:references></p:pivotArea></p:pivotAreas></p:conditionalFormat></p:conditionalFormats></p:pivotTableDefinition>"#
    );
    let cache = format!(r#"<p:pivotCacheDefinition xmlns:p="{ns}"/>"#);
    let scopes =
        parse_pivot_conditional_scopes(source.as_bytes(), cache.as_bytes(), false, LIMIT).unwrap();
    assert_eq!(scopes[0].areas[0].field, Some(u32::MAX - 1));
    assert_eq!(scopes[0].areas[0].references[0].field, u32::MAX - 1);
    assert_eq!(
        scopes[0].areas[0].references[0].items,
        [PivotAreaItem::Index(4)]
    );
}

#[test]
fn invalid_outer_counts_and_foreign_selection_elements_are_rejected() {
    let source = format!(
        r#"<pivotTableDefinition xmlns="{NS}"><conditionalFormats count="1"><conditionalFormat priority="1"><pivotAreas count="1"><pivotArea/></pivotAreas></conditionalFormat></conditionalFormats></pivotTableDefinition>"#
    );
    let cache = format!(r#"<pivotCacheDefinition xmlns="{NS}"/>"#);
    for malformed in [
        source.replace(
            "<conditionalFormats count=\"1\"",
            "<conditionalFormats count=\"2\"",
        ),
        source.replace("<pivotAreas count=\"1\"", "<pivotAreas count=\"2\""),
        source.replace("priority=\"1\"", "priority=\"0\""),
        source.replace("<pivotArea/>", "<pivotArea xmlns=\"urn:foreign\"/>"),
        source.replace("<conditionalFormats ", "<conditionalFormats xmlns=\"urn:foreign\" "),
        source.replace("<pivotArea/>", "<pivotArea><references xmlns=\"urn:foreign\"><reference field=\"0\"/></references></pivotArea>"),
        source.replace("<pivotArea/>", "<pivotArea><references/><references/></pivotArea>"),
        source.replace("</pivotTableDefinition>", "<conditionalFormats count=\"0\"/></pivotTableDefinition>"),
    ] {
        assert!(
            parse_pivot_conditional_scopes(malformed.as_bytes(), cache.as_bytes(), false, LIMIT)
                .is_err()
        );
    }
    assert!(
        parse_pivot_conditional_scopes(
            format!(r#"<pivotTableDefinition xmlns="{NS}"/>"#).as_bytes(),
            b"",
            false,
            LIMIT
        )
        .unwrap()
        .is_empty()
    );
}
