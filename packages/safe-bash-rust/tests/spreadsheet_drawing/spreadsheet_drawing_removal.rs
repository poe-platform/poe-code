use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};
use std::sync::Arc;
const LIMIT: usize = 64 * 1024 * 1024;
const IMAGE: &[u8] = include_bytes!("../fixtures/drawings/image01.xlsx");
const MIXED: &[u8] = include_bytes!("../fixtures/drawings/image06.xlsx");

#[test]
fn removing_images_or_charts_prunes_only_their_owned_parts() {
    for ordinal in [0, 1] {
        let mut book = Spreadsheet::import_xlsx(MIXED, LIMIT).unwrap();
        let original = book.sheets[0].drawing.as_ref().unwrap().as_ref().clone();
        let before = original.anchors(&book.sheets[0], &mut { LIMIT }).unwrap();
        let mut drawing = original.clone();
        assert_eq!(
            drawing.remove_objects(&[ordinal], &mut { LIMIT }).unwrap(),
            vec![ordinal]
        );
        let after = drawing.anchors(&book.sheets[0], &mut { LIMIT }).unwrap();
        assert_eq!(after, vec![before[1 - ordinal].clone()]);
        book.sheets[0].drawing = Some(Arc::new(drawing));
        book.edit(&[(0, 0, 0, "42")], LIMIT).unwrap();
        let bytes = book.export_xlsx(LIMIT).unwrap();
        let parts = parse_zip_archive(&bytes).unwrap();
        let images = parts.iter().filter(|p| p.name.ends_with(".png")).count();
        let charts = parts
            .iter()
            .filter(|p| std::str::from_utf8(&p.content).is_ok_and(|s| s.contains("<c:chartSpace ")))
            .count();
        assert_eq!((images, charts), if ordinal == 0 { (0, 1) } else { (1, 0) });
        let reopened = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        assert_eq!(reopened.input(0, 0, 0), "42");
        assert_eq!(reopened.export_xlsx(LIMIT).unwrap(), bytes);
        let json = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        assert_eq!(
            json.export_xlsx(LIMIT).unwrap(),
            book.export_xlsx(LIMIT).unwrap()
        );
    }
}

fn duplicate_image(alternate: bool) -> Vec<u8> {
    let mut parts = parse_zip_archive(IMAGE).unwrap();
    let drawing = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    let xml = String::from_utf8(drawing.content.clone()).unwrap();
    let start = xml.find("<xdr:twoCellAnchor").unwrap();
    let end = xml.find("</xdr:twoCellAnchor>").unwrap() + "</xdr:twoCellAnchor>".len();
    let anchor = &xml[start..end];
    let first = if alternate {
        format!(
            r#"<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="xdr">{anchor}</mc:Choice><mc:Fallback>{anchor}</mc:Fallback></mc:AlternateContent>"#
        )
    } else {
        anchor.to_owned()
    };
    drawing.content = format!("{}{}{}{}", &xml[..start], first, anchor, &xml[end..]).into_bytes();
    serialize_zip_archive(&parts)
}

#[test]
fn shared_image_assets_survive_until_the_last_user_is_removed() {
    let bytes = duplicate_image(false);
    let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    let mut drawing = book.sheets[0].drawing.as_ref().unwrap().as_ref().clone();
    assert_eq!(
        drawing.remove_objects(&[0], &mut { LIMIT }).unwrap(),
        vec![0]
    );
    book.sheets[0].drawing = Some(Arc::new(drawing.clone()));
    let output = book.export_xlsx(LIMIT).unwrap();
    assert_eq!(
        parse_zip_archive(&output)
            .unwrap()
            .iter()
            .filter(|p| p.name.ends_with(".png"))
            .count(),
        1
    );
    assert_eq!(
        drawing.remove_objects(&[0], &mut { LIMIT }).unwrap(),
        vec![0]
    );
    assert!(
        drawing
            .anchors(&book.sheets[0], &mut { LIMIT })
            .unwrap()
            .is_empty()
    );
    book.sheets[0].drawing = Some(Arc::new(drawing));
    assert_eq!(
        parse_zip_archive(&book.export_xlsx(LIMIT).unwrap())
            .unwrap()
            .iter()
            .filter(|p| p.name.ends_with(".png"))
            .count(),
        0
    );
}

#[test]
fn deleting_an_alternate_representation_removes_all_its_variants_only() {
    for index in [0, 1] {
        let mut book = Spreadsheet::import_xlsx(&duplicate_image(true), LIMIT).unwrap();
        let mut drawing = book.sheets[0].drawing.as_ref().unwrap().as_ref().clone();
        assert_eq!(
            drawing.remove_objects(&[index], &mut { LIMIT }).unwrap(),
            vec![0, 1]
        );
        assert_eq!(
            drawing
                .anchors(&book.sheets[0], &mut { LIMIT })
                .unwrap()
                .len(),
            1
        );
        book.sheets[0].drawing = Some(Arc::new(drawing));
        let output = book.export_xlsx(LIMIT).unwrap();
        let parts = parse_zip_archive(&output).unwrap();
        assert!(!parts.iter().any(|p| {
            std::str::from_utf8(&p.content).is_ok_and(|s| s.contains("<mc:AlternateContent"))
        }));
        assert_eq!(parts.iter().filter(|p| p.name.ends_with(".png")).count(), 1);
    }
}

#[test]
fn failed_removals_are_atomic_and_empty_selection_retains_exact_excel() {
    let mut book = Spreadsheet::import_xlsx(MIXED, LIMIT).unwrap();
    let before = book.to_json();
    let mut drawing = book.sheets[0].drawing.as_ref().unwrap().as_ref().clone();
    assert!(drawing.remove_objects(&[], &mut 0).unwrap().is_empty());
    for (selection, budget) in [
        (&[2][..], LIMIT),
        (&[0, 2][..], LIMIT),
        (&[0][..], 0),
        (&[0][..], 1024),
    ] {
        assert!(drawing.remove_objects(selection, &mut { budget }).is_err());
        book.sheets[0].drawing = Some(Arc::new(drawing.clone()));
        assert_eq!(book.to_json(), before);
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), MIXED);
    }
}

#[test]
fn ambiguous_multi_object_alternatives_reject_partial_deletion_atomically() {
    let mut parts = parse_zip_archive(&duplicate_image(true)).unwrap();
    let drawing = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    let xml = String::from_utf8(drawing.content.clone()).unwrap();
    let start = xml.find("<xdr:twoCellAnchor").unwrap();
    let end = xml.find("</xdr:twoCellAnchor>").unwrap() + "</xdr:twoCellAnchor>".len();
    drawing.content = xml
        .replace("</mc:Choice>", &format!("{}</mc:Choice>", &xml[start..end]))
        .into_bytes();
    let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    let before = book.to_json();
    let mut drawing = book.sheets[0].drawing.as_ref().unwrap().as_ref().clone();
    assert!(drawing.remove_objects(&[0], &mut { LIMIT }).is_err());
    book.sheets[0].drawing = Some(Arc::new(drawing));
    assert_eq!(book.to_json(), before);
}

#[test]
fn removal_resolves_scoped_relationship_aliases_and_preserves_other_sheets() {
    let mut parts = parse_zip_archive(MIXED).unwrap();
    let drawing = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    let xml = String::from_utf8(drawing.content.clone()).unwrap();
    drawing.content=xml.replace("<a:blip r:embed=",r#"<a:blip xmlns:asset="http://schemas.openxmlformats.org/officeDocument/2006/relationships" asset:embed="#).into_bytes();
    let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    // Both sheets initially share Arc-backed assets; editing one must not mutate the other.
    let copy = book.add_sheet("Copy").unwrap();
    book.sheets[copy].drawing = book.sheets[0].drawing.clone();
    let mut drawing = book.sheets[0].drawing.as_ref().unwrap().as_ref().clone();
    assert_eq!(
        drawing.remove_objects(&[0], &mut { LIMIT }).unwrap(),
        vec![0]
    );
    book.sheets[0].drawing = Some(Arc::new(drawing));
    let bytes = book.export_xlsx(LIMIT).unwrap();
    let parts = parse_zip_archive(&bytes).unwrap();
    assert_eq!(parts.iter().filter(|p| p.name.ends_with(".png")).count(), 1);
    let reopened = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    assert_eq!(reopened.sheets.len(), 2);
    assert_eq!(
        reopened.sheets[1]
            .drawing
            .as_ref()
            .unwrap()
            .anchors(&reopened.sheets[1], &mut { LIMIT })
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn shapes_connectors_and_groups_remove_whole_objects_without_changing_survivors() {
    for source in [
        include_bytes!("../fixtures/drawings/textbox01.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/connectors.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/groups.xlsx").as_slice(),
    ] {
        let book = Spreadsheet::import_xlsx(source, LIMIT).unwrap();
        let original = book.sheets[0].drawing.as_ref().unwrap();
        let anchors = original.anchors(&book.sheets[0], &mut { LIMIT }).unwrap();
        for index in [0, anchors.len() - 1] {
            let mut drawing = original.as_ref().clone();
            assert_eq!(
                drawing.remove_objects(&[index], &mut { LIMIT }).unwrap(),
                vec![index]
            );
            let expected: Vec<_> = anchors
                .iter()
                .enumerate()
                .filter(|(i, _)| *i != index)
                .map(|(_, a)| a.clone())
                .collect();
            assert_eq!(
                drawing.anchors(&book.sheets[0], &mut { LIMIT }).unwrap(),
                expected
            );
        }
    }
}

#[test]
fn budget_exhaustion_after_parsing_keeps_the_original_drawing_graph() {
    let mut book = Spreadsheet::import_xlsx(MIXED, LIMIT).unwrap();
    let before = book.to_json();
    let original = book.sheets[0].drawing.as_ref().unwrap().as_ref().clone();
    let mut measured = original.clone();
    let mut remaining = LIMIT;
    measured.remove_objects(&[0], &mut remaining).unwrap();
    let needed = LIMIT - remaining;
    assert!(needed > 1000);
    let mut drawing = original.clone();
    assert!(drawing.remove_objects(&[0], &mut { needed - 1 }).is_err());
    book.sheets[0].drawing = Some(Arc::new(drawing));
    assert_eq!(book.to_json(), before);
}
