use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::{codecs::parse_zip_archive, spreadsheet::Spreadsheet};
use std::collections::BTreeMap;

const LIMIT: usize = 50_000_000;
const SOURCE: &[u8] = include_bytes!("../fixtures/threaded-review.xlsx");

fn elements<'a>(nodes: &'a [Node], name: &str) -> Vec<&'a Element> {
    let mut found = Vec::new();
    for node in nodes {
        if let Node::Element(el) = node {
            if el.tag.rsplit(':').next() == Some(name) {
                found.push(el);
            }
            found.extend(elements(&el.children, name));
        }
    }
    found
}
fn attr<'a>(el: &'a Element, name: &str) -> &'a str {
    el.attrs
        .iter()
        .find(|(key, _)| key == name)
        .map_or("", |(_, v)| v)
}
fn parts(bytes: &[u8]) -> BTreeMap<String, xml::Document> {
    parse_zip_archive(bytes)
        .unwrap()
        .into_iter()
        .filter(|part| part.name.ends_with(".xml") || part.name.ends_with(".rels"))
        .map(|part| {
            (
                part.name,
                xml::parse(std::str::from_utf8(&part.content).unwrap(), None, None).unwrap(),
            )
        })
        .collect()
}
fn check_thread(bytes: &[u8], reference: &str) {
    let archive = parts(bytes);
    let messages: Vec<_> = archive
        .values()
        .flat_map(|doc| elements(&doc.nodes, "threadedComment"))
        .collect();
    assert_eq!(
        messages.len(),
        2,
        "both review messages must survive saving"
    );
    let people: BTreeMap<_, _> = archive
        .values()
        .flat_map(|doc| elements(&doc.nodes, "person"))
        .map(|person| {
            (
                attr(person, "id"),
                (
                    attr(person, "displayName"),
                    attr(person, "userId"),
                    attr(person, "providerId"),
                ),
            )
        })
        .collect();
    for (message, (name, date, text)) in messages.iter().zip([
        (
            "Reviewer",
            "2026-03-24T09:25:49.80",
            "Please confirm the balance",
        ),
        ("Owner", "2026-04-07T14:14:05.49", "Balance confirmed"),
    ]) {
        assert_eq!(attr(message, "ref"), reference);
        assert_eq!(attr(message, "dT"), date);
        let person = people[attr(message, "personId")];
        assert_eq!(person.0, name);
        assert_eq!(person.1, format!("{}@example.invalid", name.to_lowercase()));
        assert_eq!(person.2, "Windows Live");
        let text_node = elements(&message.children, "text")[0];
        assert!(matches!(&text_node.children[0], Node::Text(value, _) if value == text));
    }
    assert_eq!(attr(messages[1], "parentId"), attr(messages[0], "id"));
    assert!(!attr(messages[0], "id").is_empty());
    for (rels, kind, mime) in [
        (
            "xl/worksheets/_rels/sheet1.xml.rels",
            "threadedComment",
            "threadedcomments",
        ),
        ("xl/_rels/workbook.xml.rels", "person", "person"),
    ] {
        let relation = elements(&archive[rels].nodes, "Relationship")
            .into_iter()
            .find(|el| {
                attr(el, "Type")
                    == format!("http://schemas.microsoft.com/office/2017/10/relationships/{kind}")
            })
            .unwrap();
        let target = attr(relation, "Target");
        let path = if target.starts_with('/') {
            target.to_owned()
        } else {
            format!("/xl/{}", target.strip_prefix("../").unwrap_or(target))
        };
        assert!(archive.contains_key(path.trim_start_matches('/')));
        assert!(
            elements(&archive["[Content_Types].xml"].nodes, "Override")
                .into_iter()
                .any(|el| attr(el, "PartName") == path
                    && attr(el, "ContentType") == format!("application/vnd.ms-excel.{mime}+xml"))
        );
    }
    assert_eq!(
        elements(&archive["xl/comments1.xml"].nodes, "comment").len(),
        1
    );
}

#[test]
fn threaded_review_survives_edits_json_and_repeated_xlsx_saves() {
    check_thread(SOURCE, "A2");
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    book.edit(&[(0, 0, 1, "Updated")], LIMIT).unwrap();
    for _ in 0..2 {
        let saved = book.export_xlsx(LIMIT).unwrap();
        check_thread(&saved, "A2");
        book = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
        book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    }
}

#[test]
fn threaded_reviews_follow_sorted_invoices_with_their_compatibility_note() {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    book.edit(
        &[
            (0, 0, 0, "Invoice"),
            (0, 0, 1, "Amount"),
            (0, 1, 0, "WEST-200"),
            (0, 1, 1, "650"),
            (0, 2, 0, "EAST-100"),
            (0, 2, 1, "400"),
        ],
        LIMIT,
    )
    .unwrap();
    book.add_table(0, "Invoices", [0, 0, 2, 1], LIMIT).unwrap();
    for (descending, reference) in [(false, "A3"), (true, "A2")] {
        book.sort_table(0, 0, descending, LIMIT).unwrap();
        let west_row = if descending { 1 } else { 2 };
        assert_eq!(book.input(0, west_row, 0), "WEST-200");
        assert_eq!(book.input(0, west_row, 1), "650");
        assert_eq!(book.input(0, 3 - west_row, 0), "EAST-100");
        assert_eq!(book.input(0, 3 - west_row, 1), "400");
        let saved = book.export_xlsx(LIMIT).unwrap();
        check_thread(&saved, reference);
        let archive = parts(&saved);
        let note = elements(&archive["xl/comments1.xml"].nodes, "comment")[0];
        assert_eq!(attr(note, "ref"), reference);
        book = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
        assert!(book.sort_table(0, 0, descending, LIMIT).unwrap().is_empty());
        check_thread(&book.export_xlsx(LIMIT).unwrap(), reference);
    }
}

#[test]
fn sorting_preserves_reviews_outside_the_table_data() {
    // A2 is respectively in the header, above the table, or left of its data.
    for area in [[1, 0, 3, 1], [2, 0, 4, 1], [0, 1, 2, 1]] {
        let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
        let [top, left, bottom, _] = area;
        book.edit(&[(0, top + 1, left, "Z"), (0, bottom, left, "A")], LIMIT)
            .unwrap();
        book.add_table(0, "Invoices", area, LIMIT).unwrap();
        assert!(!book.sort_table(0, 0, false, LIMIT).unwrap().is_empty());
        check_thread(&book.export_xlsx(LIMIT).unwrap(), "A2");
    }
}

#[test]
fn threaded_reviews_follow_grid_edits_and_deleted_cells_remove_the_discussion() {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    book.edit_axis(0, false, 1, 2, LIMIT).unwrap();
    book.edit_axis(0, true, 0, 1, LIMIT).unwrap();
    check_thread(&book.export_xlsx(LIMIT).unwrap(), "B4");
    book.edit_axis(0, false, 3, -1, LIMIT).unwrap();
    let archive = parts(&book.export_xlsx(LIMIT).unwrap());
    assert!(
        archive
            .values()
            .all(|doc| elements(&doc.nodes, "threadedComment").is_empty())
    );
}

#[test]
fn threaded_reviews_resolve_relocated_parts_and_reject_missing_parts() {
    use safe_bash_rust::commands::codecs::serialize_zip_archive;
    let mut archive = parse_zip_archive(SOURCE).unwrap();
    for part in &mut archive {
        if part.name.ends_with(".rels") {
            part.content = String::from_utf8(part.content.clone())
                .unwrap()
                .replace(
                    "../threadedComments/threadedComment1.xml",
                    "/xl/review/discussion.xml",
                )
                .replace("persons/person.xml", "review/people.xml")
                .into_bytes();
        } else if part.name == "[Content_Types].xml" {
            part.content = String::from_utf8(part.content.clone()).unwrap()
                .replace("/xl/threadedComments/threadedComment1.xml", "/xl/review/discussion.xml")
                .replace("/xl/persons/person.xml", "/xl/review/people.xml")
                .into_bytes();
        } else if part.name == "xl/threadedComments/threadedComment1.xml" {
            part.name = "xl/review/discussion.xml".into();
        } else if part.name == "xl/persons/person.xml" {
            part.name = "xl/review/people.xml".into();
        }
    }
    let bytes = serialize_zip_archive(&archive);
    let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
    check_thread(&book.export_xlsx(LIMIT).unwrap(), "A2");
    book.edit(&[(0, 10, 4, "Unrelated edit")], LIMIT).unwrap();
    check_thread(&book.export_xlsx(LIMIT).unwrap(), "A2");
    for missing in ["xl/review/discussion.xml", "xl/review/people.xml"] {
        let retained: Vec<_> = parse_zip_archive(&bytes)
            .unwrap()
            .into_iter()
            .filter(|part| part.name != missing)
            .collect();
        assert!(
            Spreadsheet::import_xlsx(&serialize_zip_archive(&retained), LIMIT).is_err(),
            "{missing}"
        );
    }
}

#[test]
fn invalid_review_links_and_cell_addresses_are_rejected() {
    use safe_bash_rust::commands::codecs::serialize_zip_archive;
    for (old, new) in [
        ("ref=\"A2\"", "ref=\"XFE2\""),
        (
            "personId=\"{4A73A60B-EAFA-41CF-BAF3-B061059D7A5C}\"",
            "personId=\"missing\"",
        ),
        (
            "parentId=\"{FB8EA27E-C1B6-4481-B034-193455CC7425}\"",
            "parentId=\"missing\"",
        ),
    ] {
        let mut archive = parse_zip_archive(SOURCE).unwrap();
        let part = archive
            .iter_mut()
            .find(|part| part.name.contains("/threadedComments/"))
            .unwrap();
        let source = std::str::from_utf8(&part.content).unwrap();
        assert!(source.contains(old));
        part.content = source.replace(old, new).into_bytes();
        assert!(
            Spreadsheet::import_xlsx(&serialize_zip_archive(&archive), LIMIT).is_err(),
            "{new}"
        );
    }
}

#[test]
fn review_metadata_and_utf16_parts_survive_json_and_grid_edits() {
    use safe_bash_rust::commands::codecs::serialize_zip_archive;
    let mut archive = parse_zip_archive(SOURCE).unwrap();
    for part in &mut archive {
        if part.name.contains("/threadedComments/") {
            let source = std::str::from_utf8(&part.content).unwrap()
                .replace("encoding='utf-8'", "encoding='utf-16'")
                .replace("ref=\"A2\"", "done=\"1\" ref=\"A2\"")
                .replace("</ns0:text>", "</ns0:text><ns0:mentions><ns0:mention personId=\"{4A73A60B-EAFA-41CF-BAF3-B061059D7A5C}\" id=\"mention-id\" startIndex=\"0\" length=\"3\"/></ns0:mentions>");
            part.content = [255, 254]
                .into_iter()
                .chain(source.encode_utf16().flat_map(u16::to_le_bytes))
                .collect();
        }
    }
    let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&archive), LIMIT).unwrap();
    book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    book.edit_axis(0, false, 0, 1, LIMIT).unwrap();
    let saved = book.export_xlsx(LIMIT).unwrap();
    check_thread(&saved, "A3");
    for doc in parts(&saved).values() {
        for comment in elements(&doc.nodes, "threadedComment") {
            assert_eq!(attr(comment, "done"), "1");
            let mention = elements(&comment.children, "mention")[0];
            assert_eq!(attr(mention, "id"), "mention-id");
            assert_eq!(attr(mention, "startIndex"), "0");
            assert_eq!(attr(mention, "length"), "3");
        }
    }
    assert!(book.export_xlsx(saved.len() - 1).is_err());
}

#[test]
fn thread_only_cells_cannot_be_pushed_off_sheet_and_limits_are_enforced() {
    use safe_bash_rust::commands::codecs::serialize_zip_archive;
    let mut archive = parse_zip_archive(SOURCE).unwrap();
    let part = archive
        .iter_mut()
        .find(|part| part.name.contains("/threadedComments/"))
        .unwrap();
    part.content = std::str::from_utf8(&part.content)
        .unwrap()
        .replace("ref=\"A2\"", "ref=\"XFD1048576\"")
        .into_bytes();
    let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&archive), LIMIT).unwrap();
    let before = book.to_json();
    for columns in [true, false] {
        assert!(book.edit_axis(0, columns, 0, 1, LIMIT).is_err());
        assert_eq!(book.to_json(), before);
    }
    let part = archive
        .iter_mut()
        .find(|part| part.name.contains("/threadedComments/"))
        .unwrap();
    part.content = std::str::from_utf8(&part.content)
        .unwrap()
        .replace("Balance confirmed", &"x".repeat(100_000))
        .into_bytes();
    let input = serialize_zip_archive(&archive);
    assert!(Spreadsheet::import_xlsx(&input, 1_000_000).is_err());
    assert!(Spreadsheet::import_xlsx(&input, LIMIT).is_ok());
}
