use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use std::fmt::Write;

fn input(name: &str) -> Vec<u8> {
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R 6 0 R] /Count 4 >>".to_owned(),
    ];
    for index in 0..4 {
        let target = 3 + (index + 1) % 4;
        let destination = if index % 2 == 0 {
            format!("/Dest [{target} 0 R /Fit]")
        } else {
            format!("/A << /S /GoTo /D [{target} 0 R /Fit] >>")
        };
        objects.push(format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /Font << /F1 11 0 R >> >> /Contents {} 0 R /Annots [<< /Subtype /Link /Rect [0 0 100 20] {destination} >> << /Subtype /Link /A << /S /URI /URI (https://example.com/) >> >>] >>", 7 + index));
    }
    for index in 0..4 {
        let content = format!("BT /F1 12 Tf 20 30 Td ({name}{}) Tj ET", index + 1);
        objects.push(format!(
            "<< /Length {} >>\nstream\n{content}\nendstream",
            content.len()
        ));
    }
    objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_owned());
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut offsets = vec![];
    for (index, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", index + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 {}\n0000000000 65535 f ", objects.len() + 1).unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        objects.len() + 1
    )
    .unwrap();
    pdf.into_bytes()
}

fn text(value: &Value) -> String {
    let Value::String(value) = value else {
        panic!("expected string: {value:?}")
    };
    String::from_utf16(value).unwrap()
}
fn array(value: &Value) -> &[Value] {
    let Value::Array(value) = value else {
        panic!("expected array: {value:?}")
    };
    value
}
fn resolve<'a>(objects: &'a Value, value: &'a Value) -> &'a Value {
    if matches!(value, Value::String(_))
        && let Some(object) = objects.get(&format!("obj:{}", text(value)))
    {
        return object
            .get("value")
            .unwrap_or_else(|| object.get("stream").unwrap().get("dict").unwrap());
    }
    value
}
fn run(shell: &mut Shell, command: &str) -> String {
    let result = shell.exec(command).unwrap();
    assert_eq!(result.exit_code, 0, "{command}: {result:?}");
    assert!(!result.used_typescript_bridge);
    result.stdout
}

#[test]
fn assembly_preserves_selected_direct_destinations() {
    for (selection, expected) in [
        ("cat", "A1 A2 A3 A4 B1 B2 B3 B4"),
        ("cat A1-4", "A1 A2 A3 A4"),
        ("cat A2-4", "A2 A3 A4"),
        ("cat A1-3", "A1 A2 A3"),
        ("cat A4-1", "A4 A3 A2 A1"),
        ("cat A1 B1 A2-4 B2-4", "A1 B1 A2 A3 A4 B2 B3 B4"),
        ("shuffle A1-4 B1-4", "A1 B1 A2 B2 A3 B3 A4 B4"),
        ("cat A1 A1east A2-4", "A1 A1 A2 A3 A4"),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        for name in ["A", "B"] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                format!("/{name}.pdf").as_bytes(),
                &input(name),
                &Default::default(),
            ))
            .unwrap();
        }
        run(
            &mut shell,
            &format!("pdftk A=/A.pdf B=/B.pdf {selection} output /out.pdf"),
        );
        let report = run(
            &mut shell,
            "qpdf /out.pdf --json --json-key=pages --json-key=qpdf",
        );
        let report = json::parse(report.as_bytes(), Default::default()).unwrap();
        let objects = &array(report.get("qpdf").unwrap())[1];
        let pages = array(report.get("pages").unwrap());
        let expected: Vec<_> = expected.split_whitespace().collect();
        assert_eq!(pages.len(), expected.len());
        let Value::Object(entries) = objects else {
            panic!("missing objects")
        };
        let page_count = entries
            .iter()
            .filter(|(_, object)| {
                object
                    .get("value")
                    .and_then(|v| v.get("/Type"))
                    .is_some_and(|v| text(v) == "/Page")
            })
            .count();
        assert_eq!(page_count, expected.len(), "no orphan page objects");
        for (index, name) in expected.iter().enumerate() {
            let page = resolve(objects, pages[index].get("object").unwrap());
            let annots = array(resolve(objects, page.get("/Annots").unwrap()));
            let link = resolve(objects, &annots[0]);
            let destination = if let Some(action) = link.get("/A") {
                resolve(objects, action).get("/D").unwrap()
            } else {
                link.get("/Dest").unwrap()
            };
            let destination = array(resolve(objects, destination));
            let target = format!(
                "{}{}",
                &name[..1],
                name[1..].parse::<usize>().unwrap() % 4 + 1
            );
            let target = expected.iter().position(|name| *name == target);
            assert_eq!(
                &destination[0],
                target
                    .map(|index| pages[index].get("object").unwrap())
                    .unwrap_or(&Value::Null),
                "{selection}: {name}"
            );
            assert_eq!(text(&destination[1]), "/Fit");
            let uri = resolve(objects, resolve(objects, &annots[1]).get("/A").unwrap());
            assert_eq!(text(uri.get("/URI").unwrap()), "u:https://example.com/");
            let contents = text(page.get("/Contents").unwrap());
            let content = run(
                &mut shell,
                &format!(
                    "qpdf /out.pdf --show-object={} --filtered-stream-data",
                    contents.split_whitespace().next().unwrap()
                ),
            );
            assert_eq!(
                content.trim(),
                format!("BT /F1 12 Tf 20 30 Td ({name}) Tj ET")
            );
            let fonts = resolve(
                objects,
                resolve(objects, page.get("/Resources").unwrap())
                    .get("/Font")
                    .unwrap(),
            );
            assert_eq!(
                text(
                    resolve(objects, fonts.get("/F1").unwrap())
                        .get("/BaseFont")
                        .unwrap()
                ),
                "/Helvetica"
            );
        }
    }
}

#[test]
fn ordinary_annotation_owners_follow_duplicate_pages() {
    for selection in ["1", "1 1"] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            include_bytes!("../../../pdf-ast/src/fixtures/annotation-parent.pdf"),
            &Default::default(),
        ))
        .unwrap();
        run(
            &mut shell,
            &format!("pdftk /in.pdf cat {selection} output /out.pdf"),
        );
        let report = run(
            &mut shell,
            "qpdf /out.pdf --json --json-key=pages --json-key=qpdf",
        );
        let report = json::parse(report.as_bytes(), Default::default()).unwrap();
        let objects = &array(report.get("qpdf").unwrap())[1];
        let pages = array(report.get("pages").unwrap());
        assert_eq!(pages.len(), selection.split_whitespace().count());
        let mut identities = std::collections::BTreeSet::new();
        for page in pages {
            let reference = page.get("object").unwrap();
            let page = resolve(objects, reference);
            let annotations = array(resolve(objects, page.get("/Annots").unwrap()));
            assert_eq!(annotations.len(), 2);
            for (index, annotation) in annotations.iter().enumerate() {
                assert!(identities.insert(text(annotation)));
                let annotation = resolve(objects, annotation);
                assert_eq!(annotation.get("/P").unwrap(), reference, "{selection}");
                assert_eq!(
                    text(annotation.get("/Subtype").unwrap()),
                    if index == 0 { "/Text" } else { "/Link" }
                );
                if index == 0 {
                    assert_eq!(
                        text(annotation.get("/Contents").unwrap()),
                        "u:annotation ownership"
                    );
                } else {
                    let action = resolve(objects, annotation.get("/A").unwrap());
                    assert_eq!(text(action.get("/S").unwrap()), "/URI");
                    assert_eq!(
                        text(action.get("/URI").unwrap()),
                        "u:https://example.com/qa-only"
                    );
                }
            }
        }
    }
}
