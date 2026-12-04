use safe_bash_rust::commands::spreadsheet::{
    Spreadsheet, TextRun, edit_text_runs, format_text_runs,
};
use std::sync::Arc;

const LIMIT: usize = 16 * 1024 * 1024;
fn run(text: &str, link: Option<&str>) -> TextRun {
    TextRun {
        text: text.into(),
        attributes: Arc::new(
            link.map(|href| vec![("href", href.into())])
                .unwrap_or_default(),
        ),
    }
}
fn workbook() -> Spreadsheet {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, "Docs & mail")], LIMIT).unwrap();
    let mut cell = book.cell(0, 0, 0).unwrap().into_owned();
    cell.rich_text = Some(Arc::new(vec![
        run("Docs", Some("https://example.com/?q=one&lang=日本語")),
        run(" & ", None),
        run("mail", Some("mailto:team@example.com")),
    ]));
    book.replace_cells(vec![(0, 0, 0, Some(cell))], LIMIT)
        .unwrap();
    book
}
fn links(book: &Spreadsheet) -> Vec<(String, Option<String>)> {
    book.cell(0, 0, 0)
        .unwrap()
        .rich_text
        .as_ref()
        .unwrap()
        .iter()
        .map(|r| {
            (
                r.text.clone(),
                r.attributes
                    .iter()
                    .find(|(k, _)| *k == "href")
                    .map(|(_, v)| v.clone()),
            )
        })
        .collect()
}
#[test]
fn independent_run_links_survive_json_and_repeated_excel_round_trips() {
    let book = workbook();
    let expected = links(&book);
    let mut reopened = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    assert_eq!(links(&reopened), expected);
    for index in 0..3 {
        reopened = Spreadsheet::import_xlsx(&reopened.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(links(&reopened), expected);
        // Force a rebuilt package, including the shared-string writer.
        reopened
            .edit(&[(0, index + 1, 1, "changed")], LIMIT)
            .unwrap();
    }
}
#[test]
fn links_follow_unicode_selection_edits_and_do_not_replace_other_styles() {
    let source = vec![run("A😀 Docs", None)];
    let linked = format_text_runs(
        &source,
        [4, 8],
        &[("href", Some("https://example.com".into()))],
        &mut { LIMIT },
    )
    .unwrap();
    assert_eq!(linked.len(), 2);
    assert_eq!(linked[0].text, "A😀 ");
    assert_eq!(linked[1].text, "Docs");
    let bold = format_text_runs(&linked, [5, 7], &[("bold", Some("1".into()))], &mut {
        LIMIT
    })
    .unwrap();
    assert!(
        bold[2]
            .attributes
            .iter()
            .any(|(k, v)| *k == "href" && v == "https://example.com")
    );
    let edited = edit_text_runs(&bold, "A😀 Documents", Some([8, 8]), &mut { LIMIT }).unwrap();
    assert!(
        edited
            .last()
            .unwrap()
            .attributes
            .iter()
            .any(|(k, _)| *k == "href")
    );
    let unlinked = format_text_runs(&bold, [4, 8], &[("href", None)], &mut { LIMIT }).unwrap();
    assert!(
        unlinked
            .iter()
            .all(|r| !r.attributes.iter().any(|(k, _)| *k == "href"))
    );
    assert!(
        unlinked
            .iter()
            .any(|r| r.attributes.iter().any(|(k, v)| *k == "bold" && v == "1"))
    );
}

// Ported behavioral cases from Univer (Apache-2.0), revision
// b2d4af1a8284188a542896f4b9371cf13cae6adf, packages/docs-hyper-link-ui/src/
// commands/commands/__tests__/hyper-link.command.spec.ts. LICENSE.Univer.
#[test]
fn univer_add_update_and_remove_link_keep_unselected_text() {
    let source = vec![run("Hello world\r\n", None)];
    let linked = format_text_runs(
        &source,
        [0, 5],
        &[("href", Some("https://added.invalid".into()))],
        &mut { LIMIT },
    )
    .unwrap();
    assert_eq!(linked[0].text, "Hello");
    assert_eq!(linked[1].text, " world\r\n");
    assert!(linked[1].attributes.is_empty());
    let updated = format_text_runs(
        &linked,
        [0, 5],
        &[("href", Some("https://after.invalid".into()))],
        &mut { LIMIT },
    )
    .unwrap();
    assert_eq!(updated[0].attributes[0].1, "https://after.invalid");
    let removed = format_text_runs(&updated, [0, 5], &[("href", None)], &mut { LIMIT }).unwrap();
    assert_eq!(removed.len(), 1);
    assert_eq!(removed[0].text, "Hello world\r\n");
    assert!(removed[0].attributes.is_empty());
}

fn rewrite_strings(book: &Spreadsheet, transform: impl Fn(&str) -> String) -> Vec<u8> {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut parts = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
    let mut found = false;
    for part in &mut parts {
        if let Ok(xml) = std::str::from_utf8(&part.content)
            && xml.contains("urn:poe-code:spreadsheet:text-link:1")
        {
            part.content = transform(xml).into_bytes();
            found = true;
        }
    }
    assert!(found, "Excel export must include the link extension");
    serialize_zip_archive(&parts)
}

#[test]
fn excel_link_extensions_follow_namespaces_and_reject_ambiguous_metadata() {
    let book = workbook();
    let changed = rewrite_strings(&book, |xml| {
        xml.replace("xmlns:pc=", "xmlns:renamed=")
            .replace("pc:link", "renamed:link")
            .replace("Ignorable=\"pc\"", "Ignorable=\"renamed\"")
    });
    assert_eq!(
        links(&Spreadsheet::import_xlsx(&changed, LIMIT).unwrap()),
        links(&book)
    );
    let foreign = rewrite_strings(&book, |xml| {
        xml.replace("urn:poe-code:spreadsheet:text-link:1", "urn:unrelated")
    });
    assert!(
        links(&Spreadsheet::import_xlsx(&foreign, LIMIT).unwrap())
            .iter()
            .all(|(_, href)| href.is_none())
    );
    for transform in [
        |xml: &str| {
            xml.replace(
                "<pc:link ",
                "<pc:link href=\"https://duplicate.invalid\"/><pc:link ",
            )
        },
        |xml: &str| xml.replace("href=", "missing="),
        |xml: &str| xml.replace("https://example.com", "https://example.com&#10;"),
    ] {
        let malformed = rewrite_strings(&book, transform);
        assert!(Spreadsheet::import_xlsx(&malformed, LIMIT).is_err());
    }
}

#[test]
fn link_targets_and_tooltips_are_bounded_in_json_and_excel() {
    for attributes in [
        vec![("href", "".into())],
        vec![("href", "x".repeat(8193))],
        vec![("href", "a\nb".into())],
        vec![
            ("href", "https://first.invalid".into()),
            ("href", "https://second.invalid".into()),
        ],
        vec![("link-tooltip", "No target".into())],
        vec![
            ("href", "https://example.com".into()),
            ("link-tooltip", "x".repeat(4097)),
        ],
    ] {
        let mut book = workbook();
        let mut cell = book.cell(0, 0, 0).unwrap().into_owned();
        cell.rich_text = Some(Arc::new(vec![TextRun {
            text: "Docs & mail".into(),
            attributes: Arc::new(attributes),
        }]));
        book.replace_cells(vec![(0, 0, 0, Some(cell))], LIMIT)
            .unwrap();
        assert!(Spreadsheet::from_json(&book.to_json(), LIMIT).is_err());
        assert!(book.export_xlsx(LIMIT).is_err());
    }
}

#[test]
fn equal_text_with_different_targets_has_independent_shared_strings_and_tooltips() {
    let mut book = workbook();
    let mut cell = book.cell(0, 0, 0).unwrap().into_owned();
    let mut runs = cell.rich_text.as_ref().unwrap().as_ref().clone();
    Arc::make_mut(&mut runs[0].attributes)
        .push(("link-tooltip", "First line\r\nSecond\t日本語".into()));
    cell.rich_text = Some(Arc::new(runs));
    book.replace_cells(vec![(0, 0, 0, Some(cell.clone()))], LIMIT)
        .unwrap();
    let mut other = cell;
    Arc::make_mut(&mut Arc::make_mut(other.rich_text.as_mut().unwrap())[0].attributes)[0].1 =
        "https://different.invalid".into();
    book.replace_cells(vec![(0, 1, 0, Some(other))], LIMIT)
        .unwrap();
    let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    for row in [0, 1] {
        let cell = reopened.cell(0, row, 0).unwrap();
        let attrs = &cell.rich_text.as_ref().unwrap()[0].attributes;
        assert_eq!(
            attrs.iter().find(|(k, _)| *k == "href").unwrap().1,
            if row == 0 {
                "https://example.com/?q=one&lang=日本語"
            } else {
                "https://different.invalid"
            }
        );
        assert_eq!(
            attrs.iter().find(|(k, _)| *k == "link-tooltip").unwrap().1,
            "First line\r\nSecond\t日本語"
        );
    }
}
