use safe_bash_rust::commands::{
    codecs::parse_zip_archive,
    spreadsheet::{PivotAreaItem, Value, parse_pivot_format_scopes},
};
const LIMIT: usize = 16 * 1024 * 1024;
const NS: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

#[test]
fn libreoffice_excel_formats_keep_style_order_and_total_selectors() {
    // LibreOffice adc1b2e5c0f9e4d43c31926e5a6b91e7e7b29014, MPL-2.0
    // (src/commands/spreadsheet/LICENSE.LibreOffice), unchanged workbooks from
    // sc/qa/unit/data/xlsx/pivot-table/PivotTableFormats{GrandTotal,SubTotals}.xlsx.
    for (input, count) in [
        (
            include_bytes!("../fixtures/libreoffice-pivot-total-scopes.xlsx").as_slice(),
            7,
        ),
        (
            include_bytes!("../fixtures/libreoffice-pivot-subtotal-scopes.xlsx").as_slice(),
            17,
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
        let scopes = parse_pivot_format_scopes(
            part("xl/pivotTables/pivotTable1.xml"),
            part("xl/pivotCache/pivotCacheDefinition1.xml"),
            false,
            LIMIT,
        )
        .unwrap();
        assert_eq!(scopes.len(), count);
        for (index, scope) in scopes.iter().enumerate() {
            assert_eq!(scope.dxf_id, Some(index as u32));
            assert_eq!(scope.action, "formatting");
        }
        if count == 7 {
            let label = &scopes[0].area;
            assert!(label.label_only && !label.data_only && label.grand_row);
            assert_eq!(label.offset, Some([255, 0, 255, 0]));
            let total = &scopes[5].area;
            assert!(total.grand_row && total.grand_column && total.data_only);
            assert!(total.collapsed_levels_are_subtotals);
            let member = &scopes[3].area.references[0];
            assert_eq!(member.field, 3);
            assert_eq!(member.subtotals, ["automatic"]);
            assert_eq!(member.items, [PivotAreaItem::Value(Value::Number(1.))]);
        } else {
            let area = &scopes[10].area;
            assert!(area.data_only && !area.label_only);
            assert_eq!(area.references.len(), 2);
            for reference in &area.references {
                assert!(!reference.selected);
                assert_eq!(reference.subtotals, ["automatic"]);
                assert_eq!(reference.items, [PivotAreaItem::Value(Value::Number(1.))]);
            }
        }
    }
}

fn pivot(formats: &str) -> String {
    format!(r#"<pivotTableDefinition xmlns="{NS}">{formats}</pivotTableDefinition>"#)
}
fn cache() -> String {
    format!(
        r#"<pivotCacheDefinition xmlns="{NS}"><cacheFields count="1"><cacheField><sharedItems count="2"><s v="East &amp; West"/><d v="1904-01-01T00:00:00"/></sharedItems></cacheField></cacheFields></pivotCacheDefinition>"#
    )
}

#[test]
fn optional_style_ids_and_nonformatting_actions_are_not_synthesized() {
    let source = pivot(
        r#"<formats count="4"><format><pivotArea/></format><format action="drill" dxfId="4294967295"><pivotArea/></format><format action="formula"><pivotArea/></format><format action="blank"><pivotArea/></format></formats>"#,
    );
    let scopes =
        parse_pivot_format_scopes(source.as_bytes(), cache().as_bytes(), false, LIMIT).unwrap();
    assert_eq!(
        scopes.iter().map(|s| s.action.as_str()).collect::<Vec<_>>(),
        ["formatting", "drill", "formula", "blank"]
    );
    assert_eq!(
        scopes.iter().map(|s| s.dxf_id).collect::<Vec<_>>(),
        [None, Some(u32::MAX), None, None]
    );
}

#[test]
fn direct_areas_share_typed_dates_categories_measure_and_position_semantics() {
    let source = pivot(
        r#"<formats><format dxfId="2"><pivotArea cacheIndex="1"><references count="3"><reference field="0"><x v="0"/><x v="1"/></reference><reference field="-2"><x v="3"/></reference><reference field="0" byPosition="1" relative="1"><x v="4"/></reference></references></pivotArea></format></formats>"#,
    );
    for date1904 in [false, true] {
        let scopes =
            parse_pivot_format_scopes(source.as_bytes(), cache().as_bytes(), date1904, LIMIT)
                .unwrap();
        let refs = &scopes[0].area.references;
        assert_eq!(
            refs[0].items,
            [
                PivotAreaItem::Value(Value::Text("East & West".into())),
                PivotAreaItem::Value(Value::Number(if date1904 { 0. } else { 1462. }))
            ]
        );
        assert_eq!(refs[1].field, u32::MAX - 1);
        assert_eq!(refs[1].items, [PivotAreaItem::Index(3)]);
        assert!(refs[2].by_position && refs[2].relative);
        assert_eq!(refs[2].items, [PivotAreaItem::Index(4)]);
    }
}

#[test]
fn strict_namespaces_and_extensions_keep_the_area_identity() {
    let ns = "http://purl.oclc.org/ooxml/spreadsheetml/main";
    let source = format!(
        r#"<p:pivotTableDefinition xmlns:p="{ns}"><p:formats count="1"><p:format dxfId="6"><p:pivotArea grandCol="1"/><p:extLst><p:ext uri="test"><other xmlns="urn:extension"/></p:ext></p:extLst></p:format></p:formats></p:pivotTableDefinition>"#
    );
    let scopes = parse_pivot_format_scopes(
        source.as_bytes(),
        cache().replace(NS, ns).as_bytes(),
        false,
        LIMIT,
    )
    .unwrap();
    assert_eq!(scopes[0].dxf_id, Some(6));
    assert!(scopes[0].area.grand_column);
}

#[test]
fn invalid_styles_actions_counts_and_area_elements_fail_as_a_whole() {
    for format in [
        r#"<format dxfId="-1"><pivotArea/></format>"#,
        r#"<format dxfId="4294967296"><pivotArea/></format>"#,
        r#"<format action="unknown"><pivotArea/></format>"#,
        r#"<format/>"#,
        r#"<format><pivotArea/><pivotArea/></format>"#,
        r#"<format xmlns="urn:foreign"><pivotArea/></format>"#,
        r#"<format><pivotArea xmlns="urn:foreign"/></format>"#,
        r#"<format><pivotArea/><unexpected/></format>"#,
        r#"<format><pivotArea cacheIndex="1"><references><reference field="0"><x v="9"/></reference></references></pivotArea></format>"#,
    ] {
        let source = pivot(&format!(
            "<formats><format dxfId=\"0\"><pivotArea/></format>{format}</formats>"
        ));
        assert!(
            parse_pivot_format_scopes(source.as_bytes(), cache().as_bytes(), false, LIMIT).is_err(),
            "{format}"
        );
    }
    for source in [
        pivot(r#"<formats count="2"><format><pivotArea/></format></formats>"#),
        pivot(r#"<formats xmlns="urn:foreign"><format><pivotArea/></format></formats>"#),
        pivot(r#"<formats/><formats/>"#),
    ] {
        assert!(
            parse_pivot_format_scopes(source.as_bytes(), cache().as_bytes(), false, LIMIT).is_err(),
            "{source}"
        );
    }
}

#[test]
fn absent_formats_do_not_require_a_cache_and_small_budgets_fail() {
    assert!(
        parse_pivot_format_scopes(pivot("").as_bytes(), b"", false, LIMIT)
            .unwrap()
            .is_empty()
    );
    let source = pivot(r#"<formats><format><pivotArea/></format></formats>"#);
    assert!(parse_pivot_format_scopes(source.as_bytes(), cache().as_bytes(), false, 1).is_err());
    assert!(parse_pivot_format_scopes(source.as_bytes(), b"<invalid/>", false, LIMIT).is_err());
}
