// Cases ported from Apache POI TestXSSFSheet.testIgnoredErrors*, revision
// 2e87c6f045a251a5687016b3d1726ff55996195b (Apache-2.0;
// ../office-package-rust/LICENSE.ApachePOI and NOTICE.ApachePOI).
use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};
const LIMIT: usize = 64 * 1024 * 1024;

fn imported(rules: &str) -> Spreadsheet {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 1, 1, "'00123"), (0, 4, 1, "'00123")], LIMIT)
        .unwrap();
    let mut parts = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
    let sheet = parts
        .iter_mut()
        .find(|p| p.name == "xl/worksheets/sheet1.xml")
        .unwrap();
    sheet.content = String::from_utf8(sheet.content.clone())
        .unwrap()
        .replace(
            "</worksheet>",
            &format!("<ignoredErrors>{rules}</ignoredErrors></worksheet>"),
        )
        .into_bytes();
    Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap()
}
fn worksheet(book: &Spreadsheet) -> String {
    let parts = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
    String::from_utf8(
        parts
            .into_iter()
            .find(|p| p.name == "xl/worksheets/sheet1.xml")
            .unwrap()
            .content,
    )
    .unwrap()
}

#[test]
fn apache_poi_single_multiple_and_repeated_error_rules_survive_edits_and_json() {
    for rules in [
        r#"<ignoredError numberStoredAsText="1" sqref="B2:D4"/>"#,
        r#"<ignoredError evalError="1" formula="1" sqref="B2:D4"/>"#,
        r#"<ignoredError evalError="1" sqref="B2:D4"/><ignoredError formula="1" sqref="B2:D4"/>"#,
    ] {
        let mut book = imported(rules);
        // Force an authored export instead of the unchanged source-package path.
        book.edit(&[(0, 0, 0, "Ordinary edit")], LIMIT).unwrap();
        for book in [
            book,
            Spreadsheet::from_json(&imported(rules).to_json(), LIMIT).unwrap(),
        ] {
            let xml = worksheet(&book);
            assert!(
                xml.contains(&format!("<ignoredErrors>{rules}</ignoredErrors>")),
                "{xml}"
            );
        }
    }
}

#[test]
fn all_flags_multiple_ranges_and_false_values_are_preserved() {
    let mut book = imported(
        r#"<ignoredError calculatedColumn="true" emptyCellReference="1" evalError="false" formula="0" formulaRange="1" listDataValidation="1" numberStoredAsText="1" twoDigitTextYear="1" unlockedFormula="1" sqref="B2:D4 F6 XFD1048576"/>"#,
    );
    let rule = &book.sheets[0].ignored_errors.as_ref().unwrap()[0];
    assert_eq!(rule.flags.len(), 9);
    assert!(rule.suppresses("numberStoredAsText", 2, 2));
    assert!(rule.suppresses("unlockedFormula", 1_048_575, 16_383));
    assert!(!rule.suppresses("numberStoredAsText", 4, 1));
    assert!(!rule.suppresses("evalError", 2, 2));
    book.edit(&[(0, 0, 0, "changed")], LIMIT).unwrap();
    let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    let rules = reopened.sheets[0].ignored_errors.as_ref().unwrap();
    assert_eq!(
        rules[0].flags,
        book.sheets[0].ignored_errors.as_ref().unwrap()[0].flags
    );
    assert_eq!(
        rules[0].ranges,
        vec![
            [1, 1, 3, 3],
            [5, 5, 5, 5],
            [1_048_575, 16_383, 1_048_575, 16_383]
        ]
    );
}

#[test]
fn structural_edits_expand_shrink_and_remove_rules() {
    let mut book = imported(r#"<ignoredError numberStoredAsText="1" sqref="B2:D4"/>"#);
    book.edit_axis(0, false, 2, 2, LIMIT).unwrap();
    assert_eq!(
        book.sheets[0].ignored_errors.as_ref().unwrap()[0].ranges,
        vec![[1, 1, 5, 3]]
    );
    book.edit_axis(0, true, 1, 1, LIMIT).unwrap();
    assert_eq!(
        book.sheets[0].ignored_errors.as_ref().unwrap()[0].ranges,
        vec![[1, 2, 5, 4]]
    );
    book.edit_axis(0, false, 1, -5, LIMIT).unwrap();
    assert!(book.sheets[0].ignored_errors.as_ref().unwrap().is_empty());
    assert!(!worksheet(&book).contains("ignoredErrors"));
}

#[test]
fn whole_axes_stay_whole_and_finite_ranges_cannot_overflow() {
    let mut book =
        imported(r#"<ignoredError numberStoredAsText="1" sqref="B1:B1048576 A2:XFD2"/>"#);
    book.edit_axis(0, false, 0, 1, LIMIT).unwrap();
    book.edit_axis(0, true, 0, 1, LIMIT).unwrap();
    assert_eq!(
        book.sheets[0].ignored_errors.as_ref().unwrap()[0].ranges,
        vec![[0, 2, 1_048_575, 2], [2, 0, 2, 16_383]]
    );
    let mut finite = imported(r#"<ignoredError formula="1" sqref="XFD1048576"/>"#);
    let before = finite.to_json();
    assert!(finite.edit_axis(0, false, 0, 1, LIMIT).is_err());
    assert_eq!(finite.to_json(), before);
}

#[test]
fn invalid_rules_fail_before_importing() {
    for rule in [
        r#"<ignoredError sqref="D4:B2"/>"#,
        r#"<ignoredError sqref="A0"/>"#,
        r#"<ignoredError sqref="XFE1"/>"#,
        r#"<ignoredError sqref="A1048577"/>"#,
        r#"<ignoredError sqref=""/>"#,
        r#"<ignoredError/>"#,
        r#"<ignoredError sqref="A1" formula="maybe"/>"#,
    ] {
        let book = Spreadsheet::new();
        let mut parts = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
        let part = parts
            .iter_mut()
            .find(|p| p.name == "xl/worksheets/sheet1.xml")
            .unwrap();
        part.content = String::from_utf8(part.content.clone())
            .unwrap()
            .replace(
                "</worksheet>",
                &format!("<ignoredErrors>{rule}</ignoredErrors></worksheet>"),
            )
            .into_bytes();
        assert!(
            Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).is_err(),
            "{rule}"
        );
    }
}
