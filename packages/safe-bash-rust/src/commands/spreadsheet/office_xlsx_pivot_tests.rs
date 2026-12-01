use super::*;
use crate::commands::spreadsheet::Spreadsheet;
use crate::commands::structured::{read_office_archive, write_zip_stored};

const LIMIT: usize = 128 * 1024 * 1024;

#[test]
fn calculated_item_intersection_scopes_import_with_cache_or_display_indexes() {
    // Original Formulon e49de9e5 (Apache-2.0, LICENSE.Formulon),
    // tests/fixtures/excel/pivot_calc/ci4b_intersection_row_item_first.xlsx.
    // Its saved Excel results are 120, 220, 520 and 2500 at these coordinates.
    let input=include_bytes!("../../../tests/fixtures/formulon-pivot-item-intersections.xlsx");
    let original=Spreadsheet::import_xlsx(input,LIMIT).unwrap();
    for (r,c,n) in [(8,1,"120"),(8,3,"220"),(14,3,"520"),(16,4,"2500")] {
        assert_eq!(original.display(0,r,c,LIMIT).unwrap(),n);
    }
    for cache_index in [false,true] { for explicit_field in [false,true] {
        let mut parts=read_office_archive(input);
        let cache=parts.get_mut("xl/pivotCache/pivotCacheDefinition1.xml").unwrap();
        let own=r#"<reference field="1" count="1"><x v="2"/></reference>"#;
        let scope=format!(r#"<reference field="0" count="1"><x v="{}"/></reference>"#,if cache_index {0} else {1});
        let references=if explicit_field {format!("{scope}{own}")} else {format!("{own}{scope}")};
        let override_xml=format!(r#"<calculatedItem {} formula="Product[A]*10"><pivotArea cacheIndex="{}"><references count="2">{references}</references></pivotArea></calculatedItem>"#,if explicit_field {r#"field="1""#} else {""},u8::from(cache_index));
        *cache=String::from_utf8(cache.clone()).unwrap().replace(r#"<calculatedItems count="2">"#,r#"<calculatedItems count="3">"#)
            .replace("</calculatedItems>",&format!("{override_xml}</calculatedItems>")).into_bytes();
        let bytes=write_zip_stored(&parts.iter().map(|(k,v)|(k.as_str(),v.as_slice())).collect::<Vec<_>>());
        let mut book=Spreadsheet::import_xlsx(&bytes,LIMIT).unwrap();
        assert_eq!(book.options.pivots.len(),1);
        for (r,c,n) in [(8,3,"1200"),(11,3,"400"),(14,3,"520"),(16,4,"3480")] {
            assert_eq!(book.display(0,r,c,LIMIT).unwrap(),n);
        }
        book.edit(&[(1,1,2,"200")],LIMIT).unwrap();
        for reopened in [&book,&Spreadsheet::from_json(&book.to_json(),LIMIT).unwrap(),
            &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(),LIMIT).unwrap()] {
            assert_eq!(reopened.display(0,8,3,LIMIT).unwrap(),"2000");
            assert_eq!(reopened.display(0,11,3,LIMIT).unwrap(),"400");
            assert_eq!(reopened.display(0,14,3,LIMIT).unwrap(),"600");
            assert_eq!(reopened.display(0,16,4,LIMIT).unwrap(),"4520");
        }
    }}
}

#[test]
fn calculated_pivot_item_value_filters_import_as_live_reports() {
    // Independent OOXML condition insertion; Combined=East+West is 30, and
    // filtering above 25 leaves only that calculated category and its total.
    let mut parts=read_office_archive(include_bytes!("../../../tests/fixtures/pivot-calculated-item.xlsx"));
    let pivot=parts.get_mut("xl/pivotTables/pivotTable1.xml").unwrap();
    *pivot=String::from_utf8(pivot.clone()).unwrap().replace("</pivotTableDefinition>",
        r#"<filters count="1"><filter fld="0" type="valueGreaterThan" id="0" iMeasureFld="0"><autoFilter ref="A1"><filterColumn colId="0"><customFilters><customFilter operator="greaterThan" val="25"/></customFilters></filterColumn></autoFilter></filter></filters></pivotTableDefinition>"#).into_bytes();
    let bytes=write_zip_stored(&parts.iter().map(|(k,v)|(k.as_str(),v.as_slice())).collect::<Vec<_>>());
    let mut book=Spreadsheet::import_xlsx(&bytes,LIMIT).unwrap();
    assert_eq!(book.options.pivots.len(),1);
    assert_eq!(book.display(1,1,0,LIMIT).unwrap(),"Combined");
    assert_eq!(book.display(1,1,1,LIMIT).unwrap(),"30");
    assert_eq!(book.display(1,2,1,LIMIT).unwrap(),"30");
    assert_eq!(book.export_xlsx(LIMIT).unwrap(),bytes);
    book.edit(&[(0,1,1,"50")],LIMIT).unwrap();
    let reopened=Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(),LIMIT).unwrap();
    // The fixture's manual item order is East, West, Combined. Filtering
    // retains that order, so East precedes Combined after the source edit.
    assert_eq!(reopened.display(1,1,0,LIMIT).unwrap(),"East");
    assert_eq!(reopened.display(1,1,1,LIMIT).unwrap(),"50");
    assert_eq!(reopened.display(1,2,0,LIMIT).unwrap(),"Combined");
    assert_eq!(reopened.display(1,2,1,LIMIT).unwrap(),"70");
    assert_eq!(reopened.display(1,3,1,LIMIT).unwrap(),"120");
}

#[test]
fn calculated_pivot_fields_bind_cache_names_after_source_headers_change() {
    // The XlsxWriter-based fixture keeps its old cache names while worksheet
    // headers change. Even names that capture a different source or calculated
    // field must not change what the cached formula's Sales reference means.
    for (region, sales) in [("Area", "Revenue"), ("Sales", "Region"), ("Sales", "Sales"), ("Half", "Sales")] {
        let mut parts = read_office_archive(include_bytes!(
            "../../../tests/fixtures/pivot-calculated-item.xlsx"
        ));
        let cache = parts.get_mut("xl/pivotCache/pivotCacheDefinition1.xml").unwrap();
        *cache = String::from_utf8(cache.clone()).unwrap().replace("cacheFields count=\"2\"", "cacheFields count=\"3\"")
            .replace("</cacheFields>", r#"<cacheField name="Half" databaseField="0" formula="Sales/2"><sharedItems/></cacheField></cacheFields>"#).into_bytes();
        let pivot = parts.get_mut("xl/pivotTables/pivotTable1.xml").unwrap();
        *pivot = String::from_utf8(pivot.clone()).unwrap().replace("pivotFields count=\"2\"", "pivotFields count=\"3\"")
            .replace(r#"<pivotField dataField="1" showAll="0"/></pivotFields>"#, r#"<pivotField showAll="0"/><pivotField dataField="1" showAll="0"/></pivotFields>"#)
            .replace(r#"name="Sum of Sales" fld="1""#, r#"name="Half" fld="2""#).into_bytes();
        let sheet = parts.get_mut("xl/worksheets/sheet1.xml").unwrap();
        *sheet = String::from_utf8(sheet.clone()).unwrap()
            .replace(">Sales</t>", &format!(">{sales}</t>"))
            .replace(r#"<c r="A1" t="inlineStr"><is><t>Region</t>"#, &format!(r#"<c r="A1" t="inlineStr"><is><t>{region}</t>"#)).into_bytes();
        let bytes = write_zip_stored(&parts.iter().map(|(k,v)| (k.as_str(),v.as_slice())).collect::<Vec<_>>());
        let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        let pivot = &book.options.pivots["SalesSummary"];
        assert_eq!(pivot.calculated_fields[0].bindings.values().copied().collect::<Vec<_>>(), vec![Some(1)], "{region}/{sales}");
        let duplicate = region == sales || region == "Half";
        // Invalid current headers report a source error without destroying the
        // cached bindings; correcting those headers must recover the report.
        let (row, column, expected) = if duplicate { (0,0,"#VALUE!") } else { (4,1,"30") };
        assert_eq!(book.display(1,row,column,LIMIT).unwrap(), expected, "{region}/{sales}");
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
        let json = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        assert_eq!(json.display(1,row,column,LIMIT).unwrap(), expected, "{region}/{sales}");
        book.edit(&[(0,0,0,"Area"),(0,0,1,"Revenue"),(0,1,1,"50")], LIMIT).unwrap();
        let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(reopened.display(1,4,1,LIMIT).unwrap(), "70");
    }
}

#[test]
fn calculated_pivot_items_recalculate_after_source_edits() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../../../tests/fixtures/pivot-calculated-item.xlsx"), LIMIT,
    ).unwrap();
    book.edit(&[(0, 1, 1, "50")], LIMIT).unwrap();
    let combined = (0..8).find(|&row| book.display(1, row, 0, LIMIT).unwrap() == "Combined").unwrap();
    assert_eq!(book.display(1, combined, 1, LIMIT).unwrap(), "70");
    let total = (0..8).find(|&row| book.display(1, row, 0, LIMIT).unwrap() == "Grand Total").unwrap();
    assert_eq!(book.display(1, total, 1, LIMIT).unwrap(), "140");
}

#[test]
fn calculated_pivot_items_ignore_stale_counts_and_accept_namespace_prefixes() {
    // Controlled ECMA-376 calculatedItem fixture using XlsxWriter's MIT-licensed
    // pivot_table02.xlsx package (238e935a, LICENSE.XlsxWriter). Source rows are
    // East=10 and West=20; the added Combined item is East+West. Excel includes
    // calculated items in totals, so the saved grand total is 60, not 30.
    let original = include_bytes!("../../../tests/fixtures/pivot-calculated-item.xlsx");
    let mut parts = read_office_archive(original);
    let cache = parts.get_mut("xl/pivotCache/pivotCacheDefinition1.xml").unwrap();
    *cache = String::from_utf8(cache.clone()).unwrap()
        .replace("<calculatedItems count=\"1\">", r#"<calculatedItems xmlns:s="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="0">"#)
        .replace("<calculatedItem ", "<s:calculatedItem ")
        .replace("</calculatedItem>", "</s:calculatedItem>")
        .into_bytes();
    // showCalcMbrs is an OLAP display setting. Excel also writes false on
    // ordinary worksheet pivots with visible calculated items (Contextures).
    let pivot = parts.get_mut("xl/pivotTables/pivotTable1.xml").unwrap();
    *pivot = String::from_utf8(pivot.clone()).unwrap().replace("showCalcMbrs=\"1\"", "showCalcMbrs=\"0\"").into_bytes();
    let prefixed = write_zip_stored(&parts.iter().map(|(k, v)| (k.as_str(), v.as_slice())).collect::<Vec<_>>());
    // Namespace prefixes and stale advisory counts must not hide item formulas.
    for bytes in [original.as_slice(), prefixed.as_slice()] {
        let book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
        let reopened = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        for book in [&book, &reopened] {
            let combined = (0..8).find(|&r| book.display(1, r, 0, LIMIT).unwrap() == "Combined").unwrap();
            assert_eq!(book.display(1, combined, 1, LIMIT).unwrap(), "30");
            assert_eq!(book.display(1, 4, 1, LIMIT).unwrap(), "60");
            assert_eq!(book.options.pivots.len(), 1);
            assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
        }
    }
}

#[test]
fn unsupported_calculated_pivot_items_keep_saved_results() {
    let mut parts = read_office_archive(include_bytes!("../../../tests/fixtures/pivot-calculated-item.xlsx"));
    let cache = parts.get_mut("xl/pivotCache/pivotCacheDefinition1.xml").unwrap();
    *cache = String::from_utf8(cache.clone()).unwrap().replace("East+West", "Other[-1]").into_bytes();
    let bytes = write_zip_stored(&parts.iter().map(|(k,v)| (k.as_str(),v.as_slice())).collect::<Vec<_>>());
    let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    assert!(book.options.pivots.is_empty());
    assert_eq!(book.display(1,3,0,LIMIT).unwrap(), "Combined");
    assert_eq!(book.display(1,3,1,LIMIT).unwrap(), "30");
    assert_eq!(book.display(1,4,1,LIMIT).unwrap(), "60");
    assert_eq!(book.export_xlsx(LIMIT).unwrap(),bytes);
}

#[test]
fn positional_calculated_pivot_items_import_as_live_formulas() {
    // The OOXML item order is East, West, Combined, with no sortType
    // override (manual). Relative offsets use that order, not label order.
    for (formula, expected, edited) in [("Region[+1]", "#REF!", "#REF!"),
        ("Region[2]", "20", "20"), ("Region[-1]", "20", "20"), ("Region[1]", "10", "50")] {
        let mut parts=read_office_archive(include_bytes!("../../../tests/fixtures/pivot-calculated-item.xlsx"));
        let cache=parts.get_mut("xl/pivotCache/pivotCacheDefinition1.xml").unwrap();
        *cache=String::from_utf8(cache.clone()).unwrap().replace("East+West",formula).into_bytes();
        let bytes=write_zip_stored(&parts.iter().map(|(k,v)|(k.as_str(),v.as_slice())).collect::<Vec<_>>());
        let mut book=Spreadsheet::import_xlsx(&bytes,LIMIT).unwrap();
        assert_eq!(book.options.pivots.len(),1);
        let combined=(0..8).find(|&r| book.display(1,r,0,LIMIT).unwrap()=="Combined").unwrap();
        assert_eq!(book.display(1,combined,1,LIMIT).unwrap(),expected);
        assert_eq!(book.export_xlsx(LIMIT).unwrap(),bytes);
        book.edit(&[(0,1,1,"50"),(0,0,0,"Area")],LIMIT).unwrap();
        let reopened=Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(),LIMIT).unwrap();
        assert_eq!(reopened.display(1,combined,1,LIMIT).unwrap(),edited);
    }
}

#[test]
fn empty_calculated_items_containers_do_not_disable_supported_pivots() {
    let mut parts = read_office_archive(include_bytes!(
        "../../../tests/fixtures/pivot-calculated-item.xlsx"
    ));
    let cache = parts.get_mut("xl/pivotCache/pivotCacheDefinition1.xml").unwrap();
    let mut xml = String::from_utf8(cache.clone()).unwrap();
    let start = xml.find("<calculatedItems").unwrap();
    let end = xml.find("</calculatedItems>").unwrap() + "</calculatedItems>".len();
    xml.replace_range(start..end, r#"<calculatedItems count="0"/>"#);
    *cache = xml.into_bytes();
    let pivot = parts.get_mut("xl/pivotTables/pivotTable1.xml").unwrap();
    *pivot = String::from_utf8(pivot.clone()).unwrap().replace(" f=\"1\"", "").into_bytes();
    let bytes = write_zip_stored(&parts.iter().map(|(k, v)| (k.as_str(), v.as_slice())).collect::<Vec<_>>());
    let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    assert_eq!(book.options.pivots.len(), 1);
    assert!((0..6).any(|row| book.display(1, row, 0, LIMIT).unwrap() == "Grand Total"
        && book.display(1, row, 1, LIMIT).unwrap() == "30"));
}

#[test]
fn pivot_caption_conditions_import_and_unknown_conditions_do_not_disappear() {
    // The original ClosedXML renamed-field workbook with a controlled OOXML
    // condition insertion. Attribute contracts follow LibreOffice's importer.
    for (kind, operand, present) in [
        ("captionBeginsWith", "Waf", true),
        ("captionNotBeginsWith", "Waf", false),
        ("captionEqual", "W*", true),
    ] {
        let mut parts = read_office_archive(include_bytes!(
            "../../../tests/fixtures/closedxml-pivot-renamed-field.xlsx"
        ));
        let bytes = parts.get_mut("xl/pivotTables/pivotTable.xml").unwrap();
        let xml = String::from_utf8(bytes.clone()).unwrap();
        *bytes=xml.replacen("<extLst>",&format!(r#"<filters count="1"><filter fld="0" type="{kind}" id="0" stringValue1="{operand}"><autoFilter ref="A1"><filterColumn colId="0"><customFilters><customFilter val="{operand}"/></customFilters></filterColumn></autoFilter></filter></filters><extLst>"#), 1).into_bytes();
        let bytes = write_zip_stored(
            &parts
                .iter()
                .map(|(k, v)| (k.as_str(), v.as_slice()))
                .collect::<Vec<_>>(),
        );
        let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        let pivot = book.options.pivots.values().next().unwrap();
        let result =
            (0..8).any(|r| book.display(pivot.sheet, r, pivot.column, LIMIT).unwrap() == "Waffles");
        assert_eq!(result, present, "{kind}");
    }
    for kind in ["dateBetween", "unknown"] {
        let mut parts = read_office_archive(include_bytes!(
            "../../../tests/fixtures/closedxml-pivot-renamed-field.xlsx"
        ));
        let bytes = parts.get_mut("xl/pivotTables/pivotTable.xml").unwrap();
        *bytes=String::from_utf8(bytes.clone()).unwrap().replacen("<extLst>",&format!(r#"<filters count="1"><filter fld="0" type="{kind}" id="0" stringValue1="10"/></filters><extLst>"#), 1).into_bytes();
        let bytes = write_zip_stored(
            &parts
                .iter()
                .map(|(k, v)| (k.as_str(), v.as_slice()))
                .collect::<Vec<_>>(),
        );
        assert!(Spreadsheet::import_xlsx(&bytes, LIMIT).is_err(), "{kind}");
    }
}

fn fixture(date: &str, serial: f64, date1904: bool, comparison: bool) -> Vec<u8> {
    let mut parts = read_office_archive(include_bytes!(
        "../../../tests/fixtures/pivot-cache-date-selection.xlsx"
    ));
    for (path, bytes) in &mut parts {
        let text = String::from_utf8(bytes.clone()).unwrap();
        let text = match path.as_str() {
            "xl/pivotCache/pivotCacheDefinition1.xml" => text.replace("2026-01-01T00:00:00", date),
            "xl/worksheets/sheet1.xml" => text.replace("<v>46023</v>", &format!("<v>{serial}</v>")),
            "xl/workbook.xml" if date1904 => text.replace("date1904=\"0\"", "date1904=\"1\""),
            "xl/pivotTables/pivotTable1.xml" if comparison => text.replace(" h=\"1\"", "").replace(
                "subtotal=\"sum\"",
                "subtotal=\"sum\" showDataAs=\"difference\" baseField=\"0\" baseItem=\"0\"",
            ),
            _ => text,
        };
        *bytes = text.into_bytes();
    }
    write_zip_stored(
        &parts
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_slice()))
            .collect::<Vec<_>>(),
    )
}

#[test]
fn pivot_cached_dates_use_the_workbook_null_date() {
    // ClosedXML 057f5976, PivotCacheRecordsReaderTests.Can_read_all_record_item_types
    // supplies the date-only case. VariousDataTypesInTableColumns/input.xlsx
    // supplies 1899-12-31 (1), 12:30 (1.5208333333333335), 2020-12-24
    // (44189), and 1899-12-30T16:30 (.6875). These are pivot-cache dates,
    // not worksheet DATEVALUE dates (which differ before March 1900).
    let cases = [
        ("2020-10-05", 44109.),
        ("1899-12-31T00:00:00", 1.),
        ("1899-12-31T12:30:00", 1.5208333333333335),
        ("2020-12-24T00:00:00", 44189.),
        ("1899-12-30T16:30:00", 0.6875),
        ("1899-12-29T12:00:00", -0.5),
        ("1900-02-28T00:00:00", 60.),
        ("1900-03-01T00:00:00", 61.),
        ("1904-01-01T00:00:00", 1462.),
        ("2026-01-01T12:00:00.125", 46023. + 43200.125 / 86400.),
        ("2026-01-01T01:00:00+01:00", 46023.),
        ("2025-12-31T19:00:00-05:00", 46023.),
        ("2026-01-01T00:00:00Z", 46023.),
    ];
    for (date, serial) in cases {
        for date1904 in [false, true] {
            let serial = serial - if date1904 { 1462. } else { 0. };
            let book = Spreadsheet::import_xlsx(&fixture(date, serial, date1904, false), LIMIT)
                .unwrap_or_else(|e| panic!("{date}, 1904={date1904}: {e}"));
            let json = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
            let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
            for restored in [&book, &json, &excel] {
                let pivot = restored.options.pivots.values().next().unwrap();
                assert!(
                    matches!(pivot.filters[0].selected.as_deref(), Some([Value::Number(n)]) if *n == serial),
                    "{date}, 1904={date1904}: serial mismatch"
                );
                assert_eq!(
                    restored.display(pivot.sheet, 1, 1, LIMIT).unwrap(),
                    "10",
                    "{date}, 1904={date1904}: filter mismatch"
                );
            }
        }
    }
}

#[test]
fn date_cache_items_can_be_named_comparison_bases() {
    for date1904 in [false, true] {
        let serial = if date1904 { 44561. } else { 46023. };
        let mut book = Spreadsheet::import_xlsx(
            &fixture("2026-01-01T00:00:00", serial, date1904, true),
            LIMIT,
        )
        .unwrap();
        let pivot = book.options.pivots.values().next().unwrap().clone();
        assert!(
            matches!(pivot.values[0].calculation.as_ref().unwrap().base_item.as_ref(), Some(PivotItem::Value(Value::Number(n))) if *n == serial)
        );
        assert_eq!(book.display(pivot.sheet, 2, 1, LIMIT).unwrap(), "10");
        book.edit(&[(pivot.source_sheet, 1, 1, "40")], LIMIT)
            .unwrap();
        let json = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        for restored in [&book, &json, &excel] {
            assert_eq!(restored.display(pivot.sheet, 2, 1, LIMIT).unwrap(), "-20");
        }
    }
}

#[test]
fn invalid_pivot_cached_dates_fail_explicitly() {
    for date in [
        "",
        "@0",
        "20261005",
        "2026-1-01",
        "1900-02-29",
        "2026-02-30",
        "0000-01-01",
        "2026-01-01T12:00",
        "2026-01-01T25:00:00",
        "2026-01-01T00:60:00",
        "2026-01-01T00:00:60",
        "2026-01-01T00:00:00.",
        "2026-01-01T00:00:00+24:00",
        "2026-01-01T00:00:00+14:01",
        "2026-01-01T00:00:00+01:60",
        "2026-01-01T00:00:00 UTC",
        "2026-01-01 junk",
        "2026-01-01Txx:yy:zz",
        "2026-01-01T00:00:00💥",
    ] {
        match Spreadsheet::import_xlsx(&fixture(date, 46023., false, false), LIMIT) {
            Ok(_) => panic!("Accepted invalid date: {date}"),
            Err(e) => assert!(e.contains("Invalid pivot item date"), "{date}: {e}"),
        }
    }
}

#[test]
fn pivot_value_conditions_read_ooxml_operands_and_measure_indices() {
    // ClosedXML 057f5976's original renamed-field workbook (MIT) has a count
    // measure over text. Insert conditions using the ECMA-376 CT_PivotFilter
    // contract, independently of this engine's exporter.
    for (operator, value, present) in [
        ("greaterThan", "0", true),
        ("greaterThan", "1", false),
        ("lessThanOrEqual", "1", true),
    ] {
        let mut parts = read_office_archive(include_bytes!(
            "../../../tests/fixtures/closedxml-pivot-renamed-field.xlsx"
        ));
        let bytes = parts.get_mut("xl/pivotTables/pivotTable.xml").unwrap();
        let mut kind = operator.to_owned();
        kind[..1].make_ascii_uppercase();
        let filter = format!(
            r#"<filters count="1"><filter fld="0" type="value{kind}" id="0" iMeasureFld="0"><autoFilter ref="A1"><filterColumn colId="0"><customFilters><customFilter operator="{operator}" val="{value}"/></customFilters></filterColumn></autoFilter></filter></filters><extLst>"#
        );
        *bytes = String::from_utf8(bytes.clone())
            .unwrap()
            .replacen("<extLst>", &filter, 1)
            .into_bytes();
        let bytes = write_zip_stored(
            &parts
                .iter()
                .map(|(k, v)| (k.as_str(), v.as_slice()))
                .collect::<Vec<_>>(),
        );
        let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        let pivot = book.options.pivots.values().next().unwrap();
        assert_eq!(
            (0..8).any(|r| book.display(pivot.sheet, r, pivot.column, LIMIT).unwrap() == "Waffles"),
            present,
            "{operator} {value}"
        );
    }
}

#[test]
fn pivot_top_conditions_read_excel_types_direction_and_amounts() {
    // Controlled CT_PivotFilter/CT_Top10 insertion into ClosedXML's unchanged
    // MIT fixture, independent of our exporter. Excel's original count filter
    // uses type="count", iMeasureFld, and nested top10 (top defaults to true).
    for (kind, attributes, operator, amount) in [
        ("count", r#"val="1""#, "topCount", 1.),
        ("count", r#"top="0" val="1""#, "bottomCount", 1.),
        ("percent", r#"percent="1" val="50""#, "topPercent", 50.),
        (
            "percent",
            r#"top="false" percent="true" val="50""#,
            "bottomPercent",
            50.,
        ),
        ("sum", r#"val="5""#, "topSum", 5.),
        ("sum", r#"top="0" val="5""#, "bottomSum", 5.),
    ] {
        let mut parts = read_office_archive(include_bytes!(
            "../../../tests/fixtures/closedxml-pivot-renamed-field.xlsx"
        ));
        let bytes = parts.get_mut("xl/pivotTables/pivotTable.xml").unwrap();
        *bytes=String::from_utf8(bytes.clone()).unwrap().replacen("<extLst>",&format!(r#"<filters count="1"><filter fld="0" type="{kind}" evalOrder="-1" id="1" iMeasureFld="0"><autoFilter ref="A1"><filterColumn colId="0"><top10 {attributes}/></filterColumn></autoFilter></filter></filters><extLst>"#),1).into_bytes();
        let bytes = write_zip_stored(
            &parts
                .iter()
                .map(|(k, v)| (k.as_str(), v.as_slice()))
                .collect::<Vec<_>>(),
        );
        let book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        let pivot = book.options.pivots.values().next().unwrap();
        let filter = pivot.filters[0].value.as_ref().unwrap();
        assert_eq!(filter.operator, operator);
        assert_eq!(filter.value, amount);
        assert_eq!(filter.measure, Some(0));
        assert!(
            (0..8).any(|r| book.display(pivot.sheet, r, pivot.column, LIMIT).unwrap() == "Waffles")
        );
    }
}

#[test]
fn malformed_pivot_top_conditions_do_not_silently_disappear() {
    for (kind, measure, children) in [
        ("count", "0", ""),
        ("count", "1", r#"<top10 val="1"/>"#),
        ("count", "0", r#"<top10 val="0"/>"#),
        ("count", "0", r#"<top10 val="1.5"/>"#),
        ("count", "0", r#"<top10 val="1" top="maybe"/>"#),
        ("count", "0", r#"<top10 val="1" percent="1"/>"#),
        ("percent", "0", r#"<top10 val="101" percent="1"/>"#),
        ("percent", "0", r#"<top10 val="25"/>"#),
        ("sum", "0", r#"<top10 val="NaN"/>"#),
        ("sum", "0", r#"<top10 val="5"/><top10 val="10"/>"#),
        (
            "sum",
            "0",
            r#"<top10 val="5"/><customFilters><customFilter val="5"/></customFilters>"#,
        ),
    ] {
        let mut parts = read_office_archive(include_bytes!(
            "../../../tests/fixtures/closedxml-pivot-renamed-field.xlsx"
        ));
        let bytes = parts.get_mut("xl/pivotTables/pivotTable.xml").unwrap();
        *bytes=String::from_utf8(bytes.clone()).unwrap().replacen("<extLst>",&format!(r#"<filters count="1"><filter fld="0" type="{kind}" id="1" iMeasureFld="{measure}"><autoFilter ref="A1"><filterColumn colId="0">{children}</filterColumn></autoFilter></filter></filters><extLst>"#),1).into_bytes();
        let bytes = write_zip_stored(
            &parts
                .iter()
                .map(|(k, v)| (k.as_str(), v.as_slice()))
                .collect::<Vec<_>>(),
        );
        assert!(
            Spreadsheet::import_xlsx(&bytes, LIMIT).is_err(),
            "{kind} {measure} {children}"
        );
    }
}

#[test]
fn pivot_date_conditions_import_independent_xml_and_reject_contradictions() {
    // Original ClosedXML date-selection fixture with controlled OOXML condition
    // insertions. This exercises import without using this engine's exporter.
    let import = |kind: &str, inner: &str, attrs: &str| {
        let mut parts = read_office_archive(include_bytes!(
            "../../../tests/fixtures/pivot-cache-date-selection.xlsx"
        ));
        let bytes = parts.get_mut("xl/pivotTables/pivotTable1.xml").unwrap();
        let xml = String::from_utf8(bytes.clone())
            .unwrap()
            .replace(" h=\"1\"", "");
        *bytes=xml.replace("</pivotTableDefinition>",&format!(r#"<filters count="1"><filter fld="0" type="{kind}" id="0" {attrs}><autoFilter ref="A1"><filterColumn colId="0">{inner}</filterColumn></autoFilter></filter></filters></pivotTableDefinition>"#)).into_bytes();
        Spreadsheet::import_xlsx(
            &write_zip_stored(
                &parts
                    .iter()
                    .map(|(k, v)| (k.as_str(), v.as_slice()))
                    .collect::<Vec<_>>(),
            ),
            LIMIT,
        )
    };
    for (kind, inner, op) in [
        (
            "dateEqual",
            r#"<customFilters><customFilter val="46023"/></customFilters>"#,
            "equal",
        ),
        (
            "dateBetween",
            r#"<customFilters and="true"><customFilter operator="lessThanOrEqual" val="46024"/><customFilter operator="greaterThanOrEqual" val="46023"/></customFilters>"#,
            "between",
        ),
        ("M1", r#"<dynamicFilter type="M1"/>"#, "M1"),
        ("Q1", r#"<dynamicFilter type="Q1"/>"#, "Q1"),
    ] {
        let book = import(kind, inner, "").unwrap();
        let pivot = book.options.pivots.values().next().unwrap();
        assert_eq!(pivot.filters[0].date.as_ref().unwrap().operator, op);
        assert_eq!(
            book.display(pivot.sheet, pivot.row + 1, pivot.column + 1, LIMIT)
                .unwrap(),
            "10"
        );
    }
    for (kind, inner, attrs) in [
        (
            "dateEqual",
            r#"<customFilters><customFilter val="NaN"/></customFilters>"#,
            "",
        ),
        (
            "dateEqual",
            r#"<customFilters><customFilter val="46023"/></customFilters>"#,
            r#"iMeasureFld="0""#,
        ),
        (
            "dateEqual",
            r#"<customFilters><customFilter operator="notEqual" val="46023"/></customFilters>"#,
            "",
        ),
        (
            "dateBetween",
            r#"<customFilters><customFilter operator="greaterThanOrEqual" val="46023"/><customFilter operator="lessThanOrEqual" val="46024"/></customFilters>"#,
            "",
        ),
        (
            "dateNotBetween",
            r#"<customFilters and="true"><customFilter operator="lessThan" val="46023"/><customFilter operator="greaterThan" val="46024"/></customFilters>"#,
            "",
        ),
        ("today", r#"<dynamicFilter type="tomorrow"/>"#, ""),
        ("today", r#"<dynamicFilter type="today" val="NaN"/>"#, ""),
        ("dateToday", r#"<dynamicFilter type="today"/>"#, ""),
        ("M13", r#"<dynamicFilter type="M13"/>"#, ""),
        (
            "today",
            r#"<dynamicFilter type="today"/><customFilters><customFilter val="46023"/></customFilters>"#,
            "",
        ),
        (
            "dateEqual",
            r#"<customFilters and="maybe"><customFilter val="46023"/></customFilters>"#,
            "",
        ),
    ] {
        assert!(
            import(kind, inner, attrs).is_err(),
            "{kind} {inner} {attrs}"
        );
    }
}

#[test]
fn mixed_calculated_fields_and_items_import_without_a_visible_source_measure() {
    // Add an independent OOXML calculated-field definition to the item fixture;
    // this exercises import without first passing through our XLSX exporter.
    let mut parts=read_office_archive(include_bytes!("../../../tests/fixtures/pivot-calculated-item.xlsx"));
    let cache=parts.get_mut("xl/pivotCache/pivotCacheDefinition1.xml").unwrap();
    *cache=String::from_utf8(cache.clone()).unwrap().replace("cacheFields count=\"2\"","cacheFields count=\"3\"")
        .replace("</cacheFields>",r#"<cacheField name="Half" databaseField="0" formula="Sales/2"><sharedItems/></cacheField></cacheFields>"#).into_bytes();
    let pivot=parts.get_mut("xl/pivotTables/pivotTable1.xml").unwrap();
    *pivot=String::from_utf8(pivot.clone()).unwrap().replace("pivotFields count=\"2\"","pivotFields count=\"3\"")
        .replace(r#"<pivotField dataField="1" showAll="0"/></pivotFields>"#,r#"<pivotField showAll="0"/><pivotField dataField="1" showAll="0"/></pivotFields>"#)
        .replace(r#"name="Sum of Sales" fld="1""#,r#"name="Half" fld="2""#).into_bytes();
    let bytes=write_zip_stored(&parts.iter().map(|(k,v)|(k.as_str(),v.as_slice())).collect::<Vec<_>>());
    let mut book=Spreadsheet::import_xlsx(&bytes,LIMIT).unwrap();
    let pivot=&book.options.pivots["SalesSummary"];
    assert_eq!((pivot.calculated_items.len(),pivot.calculated_fields.len()),(1,1));
    let combined=(0..8).find(|&r| book.display(1,r,0,LIMIT).unwrap()=="Combined").unwrap();
    assert_eq!(book.display(1,combined,1,LIMIT).unwrap(),"15");
    assert_eq!(book.display(1,4,1,LIMIT).unwrap(),"30");
    assert_eq!(book.export_xlsx(LIMIT).unwrap(),bytes);
    book.edit(&[(0,1,1,"50"),(0,0,1,"Revenue")],LIMIT).unwrap();
    let reopened=Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(),LIMIT).unwrap();
    assert_eq!(reopened.display(1,combined,1,LIMIT).unwrap(),"35");
    assert_eq!(reopened.display(1,4,1,LIMIT).unwrap(),"70");
}

#[test]
fn pivot_value_sort_scope_uses_the_chosen_opposite_axis_member() {
    // Formulon's original Excel autosort report (e49de9e5, Apache-2.0).
    // Add a North selection using ISO/IEC 29500 pivotArea/reference metadata.
    // An edit in South must not change a sort by North's amounts.
    for cache_index in [false,true] {
        let mut parts=read_office_archive(include_bytes!("../../../tests/fixtures/pivot-autosort-3.xlsx"));
        let part=parts.get_mut("xl/pivotTables/pivotTable1.xml").unwrap();
        let mut xml=String::from_utf8(part.clone()).unwrap();
        xml=xml.replace("<autoSortScope><pivotArea ",&format!("<autoSortScope><pivotArea cacheIndex=\"{}\" ",u8::from(cache_index)));
        xml=xml.replace("<references count=\"1\">",r#"<references count="2"><reference field="0" count="1" selected="0"><x v="1"/></reference>"#);
        // The view puts North first; its cache index remains one.
        xml=xml.replacen(r#"<item x="0"/><item x="1"/>"#,r#"<item x="1"/><item x="0"/>"#,1);
        if !cache_index {xml=xml.replace(r#"<reference field="0" count="1" selected="0"><x v="1"/>"#,r#"<reference field="0" count="1" selected="0"><x v="0"/>"#);}
        *part=xml.into_bytes();
        let bytes=write_zip_stored(&parts.iter().map(|(k,v)|(k.as_str(),v.as_slice())).collect::<Vec<_>>());
        let mut book=Spreadsheet::import_xlsx(&bytes,LIMIT).unwrap();
        assert_eq!(book.options.pivots.len(),1,"selected-member sorting must stay live");
        let pivot=book.options.pivots.values().next().unwrap().clone();
        book.edit(&[(0,7,2,"1000")],LIMIT).unwrap();
        let check=|book:&Spreadsheet| {
            let labels=(1..=3).map(|c|book.display(pivot.sheet,pivot.row+1,pivot.column+c,LIMIT).unwrap()).collect::<Vec<_>>();
            assert_eq!(labels,["Fig","Pear","Apple"]);
        };
        check(&book);
        check(&Spreadsheet::from_json(&book.to_json(),LIMIT).unwrap());
        check(&Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(),LIMIT).unwrap());
    }
}

#[test]
fn pivot_value_sort_scope_rejects_invalid_indexes_and_retains_unsupported_reports() {
    for (reference, malformed) in [
        (r#"<reference field="0"><x v="999"/></reference>"#,true),
        (r#"<reference field="99"><x v="0"/></reference>"#,true),
        (r#"<reference field="0"><x v="1"/></reference><reference field="0"><x v="2"/></reference>"#,true),
        (r#"<reference field="0" relative="1"><x v="1"/></reference>"#,false),
        (r#"<reference field="0" byPosition="1"><x v="1"/></reference>"#,false),
        (r#"<reference field="0" sumSubtotal="1"><x v="1"/></reference>"#,false),
        (r#"<reference field="0"><x v="1"/><x v="2"/></reference>"#,false),
        (r#"<reference field="1"><x v="0"/></reference>"#,false),
    ] {
        let mut parts=read_office_archive(include_bytes!("../../../tests/fixtures/pivot-autosort-3.xlsx"));
        let part=parts.get_mut("xl/pivotTables/pivotTable1.xml").unwrap();
        *part=String::from_utf8(part.clone()).unwrap().replace("<references count=\"1\">",&format!("<references>{reference}")).into_bytes();
        let bytes=write_zip_stored(&parts.iter().map(|(k,v)|(k.as_str(),v.as_slice())).collect::<Vec<_>>());
        let result=Spreadsheet::import_xlsx(&bytes,LIMIT);
        if malformed {assert!(result.is_err(),"{reference}");} else {
            let book=result.unwrap();
            assert!(book.options.pivots.is_empty(),"{reference}");
            assert_eq!(book.export_xlsx(LIMIT).unwrap(),bytes);
        }
    }
}
