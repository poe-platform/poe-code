use safe_bash_rust::commands::spreadsheet::{
    PrintHeaderFields, Spreadsheet, Style, print_header_runs,
};
const LIMIT: usize = 64 * 1024 * 1024;
#[test]
fn xlsxwriter_header_and_footer_positions_use_authored_point_sizes() {
    for (source, ids, expected) in [
        (
            include_bytes!("../fixtures/header-images/header_image03.xlsx").as_slice(),
            ["LH", "CH", "RH"],
            [24., 17.25, 54.],
        ),
        (
            include_bytes!("../fixtures/header-images/header_image04.xlsx").as_slice(),
            ["LF", "CF", "RF"],
            [24., 17.25, 54.],
        ),
        (
            include_bytes!("../fixtures/header-images/header_image13.xlsx").as_slice(),
            ["LH", "CH", "RH"],
            [63.75, 30.75, 15.],
        ),
        (
            include_bytes!("../fixtures/header-images/header_image14.xlsx").as_slice(),
            ["LH", "CH", "RH"],
            [63.75, 30.75, 15.],
        ),
    ] {
        let book = Spreadsheet::import_xlsx(source, LIMIT).unwrap();
        let images = book.sheets[0].header_images.as_ref().unwrap();
        for (id, size) in ids.into_iter().zip(expected) {
            let image = images.render_header_image(id, LIMIT).unwrap();
            assert_eq!(image.size, [size, size]);
            assert!(image.svg.contains("data:image/"));
            assert!(image.svg.contains("base64,"));
            assert!(images.render_header_image(id, 64).is_err());
        }
        assert!(images.render_header_image("missing", LIMIT).is_err());
    }
}
#[test]
fn picture_controls_remain_structural_between_literal_text_runs() {
    let fields = PrintHeaderFields {
        page: 1,
        pages: 2,
        sheet: "Sheet1",
        file: "&G",
        path: "",
        date: "",
        time: "",
    };
    let runs = print_header_runs(
        "&Lbefore&Gafter&C&F&&G&R&G",
        &fields,
        &Style::default(),
        None,
        LIMIT,
    )
    .unwrap();
    assert_eq!(runs[0].len(), 3);
    assert_eq!(runs[0][0].text, "before");
    assert!(runs[0][1].image);
    assert_eq!(runs[0][2].text, "after");
    assert_eq!(runs[1][0].text, "&G&G");
    assert!(!runs[1][0].image);
    assert!(runs[2][0].image);
}

#[test]
fn every_xlsxwriter_header_image_fixture_renders_all_authored_slots() {
    macro_rules! fixtures {($($n:literal => $count:literal),*) => {[$((stringify!($n), include_bytes!(concat!("../fixtures/header-images/header_image", stringify!($n), ".xlsx")).as_slice(), $count)),*]};}
    for (name, source, count) in fixtures![01=>1,02=>2,03=>3,04=>3,05=>2,06=>2,07=>1,08=>1,09=>1,10=>1,11=>1,12=>1,13=>3,14=>3,15=>2,16=>4,17=>6,18=>6,19=>1,20=>1,22=>1]
    {
        let book = Spreadsheet::import_xlsx(source, LIMIT).unwrap();
        let before = book.to_json();
        let mut rendered = 0;
        for images in book.sheets.iter().filter_map(|s| s.header_images.as_ref()) {
            for id in ["LH", "CH", "RH", "LF", "CF", "RF"] {
                if let Ok(image) = images.render_header_image(id, LIMIT) {
                    assert!(image.svg.contains("data:image/"));
                    rendered += 1;
                }
            }
        }
        assert_eq!(rendered, count, "fixture {name}");
        assert_eq!(book.to_json(), before);
    }
}

#[test]
fn cropped_flipped_and_aliased_images_render_without_changing_their_source() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut parts =
        parse_zip_archive(include_bytes!("../fixtures/header-images/header_image01.xlsx")).unwrap();
    let vml = parts.iter_mut().find(|p| p.name.ends_with(".vml")).unwrap();
    vml.content = String::from_utf8(vml.content.clone())
        .unwrap()
        .replace("xmlns:o=", "xmlns:office=")
        .replace("o:", "office:")
        .replace("position:absolute;", "position:absolute;flip:x;")
        .replace("<v:imagedata ", r#"<v:imagedata cropleft="32768f" "#)
        .into_bytes();
    let source = serialize_zip_archive(&parts);
    let book = Spreadsheet::import_xlsx(&source, LIMIT).unwrap();
    let before = book.to_json();
    let image = book.sheets[0]
        .header_images
        .as_ref()
        .unwrap()
        .render_header_image("LH", LIMIT)
        .unwrap();
    assert_eq!(image.size, [24., 24.]);
    assert!(image.svg.contains(r#"x="-24""#));
    assert!(image.svg.contains(r#"width="48""#));
    assert!(image.svg.contains("scale(-1 1)"));
    assert_eq!(book.to_json(), before);
}

#[test]
fn missing_external_and_invalid_pictures_report_errors_without_fetching_or_mutating() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    for external in [false, true] {
        let mut parts =
            parse_zip_archive(include_bytes!("../fixtures/header-images/header_image01.xlsx"))
                .unwrap();
        let part = parts
            .iter_mut()
            .find(|p| {
                p.name
                    .ends_with(if external { ".vml.rels" } else { ".vml" })
            })
            .unwrap();
        let source = String::from_utf8(part.content.clone()).unwrap();
        part.content = if external {
            source.replace("Target=", r#"TargetMode="External" Target="#)
        } else {
            source.replace("<v:imagedata ", r#"<v:imagedata cropleft="65536f" "#)
        }
        .into_bytes();
        let book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
        let before = book.to_json();
        let error = book.sheets[0]
            .header_images
            .as_ref()
            .unwrap()
            .render_header_image("LH", LIMIT)
            .err()
            .unwrap();
        assert!(
            error.contains(if external { "External" } else { "crop" }),
            "{error}"
        );
        assert_eq!(book.to_json(), before);
    }
}
