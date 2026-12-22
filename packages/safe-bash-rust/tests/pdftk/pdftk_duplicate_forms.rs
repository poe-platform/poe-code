use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{fmt::Write, sync::Arc};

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
        return object.get("value").unwrap();
    }
    value
}

fn form_pdf(kind: &str) -> Vec<u8> {
    let mut objects = vec![
        String::new(),
        String::new(),
        String::new(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),
    ];
    let parent = if matches!(kind, "nested" | "numeric" | "shared") {
        objects.push(String::new());
        Some(5)
    } else {
        None
    };
    let mut pages = Vec::new();
    let mut fields = Vec::new();
    for index in 0..(if kind == "distinct" {
        4
    } else if kind == "shared" {
        2
    } else {
        1
    }) {
        let page = objects.len() + 1;
        pages.push(page);
        objects.push(String::new());
        let mut widgets = Vec::new();
        for count in 0..(if kind == "shared" { 2 } else { 1 }) {
            let widget = objects.len() + 1;
            widgets.push(widget);
            fields.push(widget);
            let field = if kind == "shared" {
                String::new()
            } else {
                format!("/FT /Tx /T (field{}) /V (initial) /DV (default)", index + 1)
            };
            objects.push(format!(
                "<< /Type /Annot /Subtype /Widget {field} /P {page} 0 R /Rect [20 {} 220 {}] {} >>",
                20 + count * 40,
                50 + count * 40,
                parent
                    .map(|p| format!("/Parent {p} 0 R"))
                    .unwrap_or_default()
            ));
        }
        objects[page - 1] = format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 120] /Resources << >> /Annots [{}] >>",
            refs(&widgets)
        );
    }
    if let Some(parent) = parent {
        let name = if kind == "numeric" {
            "1"
        } else if kind == "shared" {
            "field1"
        } else {
            "person"
        };
        objects[parent - 1] = format!(
            "<< /T ({name}) /Kids [{}] {} >>",
            refs(&fields),
            if kind == "shared" {
                "/FT /Tx /V (initial) /DV (default)"
            } else {
                ""
            }
        );
        fields = vec![parent];
    }
    objects[0] = "<< /Type /Catalog /Pages 2 0 R /AcroForm 3 0 R >>".into();
    objects[1] = format!(
        "<< /Type /Pages /Count {} /Kids [{}] >>",
        pages.len(),
        refs(&pages)
    );
    // Sharing immutable image bytes must not share editable page/widget/field objects.
    let image = objects.len() + 1;
    objects.push("<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length 7 >>\nstream\nff0000>\nendstream".into());
    for page in &pages {
        objects[page - 1] = objects[page - 1].replace(
            "/Resources << >>",
            &format!("/Resources << /XObject << /Im {image} 0 R >> >>"),
        );
    }
    objects[2] = format!(
        "<< /Fields [{}] /DA (/Helv 12 Tf 0 g) /DR << /Font << /Helv 4 0 R >> >> >>",
        refs(&fields)
    );
    let mut pdf = "%PDF-1.7\n".to_owned();
    let mut offsets = vec![0];
    for (index, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", index + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 {}\n0000000000 65535 f ", objects.len() + 1).unwrap();
    for offset in offsets.into_iter().skip(1) {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF",
        objects.len() + 1
    )
    .unwrap();
    pdf.into_bytes()
}

fn refs(numbers: &[usize]) -> String {
    numbers
        .iter()
        .map(|number| format!("{number} 0 R "))
        .collect()
}

fn widgets(shell: &mut Shell, path: &str) -> Vec<Vec<(String, String)>> {
    let result = shell
        .exec(&format!(
            "qpdf {path} --json --json-key=pages --json-key=qpdf"
        ))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let report = json::parse(result.stdout.as_bytes(), Default::default()).unwrap();
    let objects = &array(report.get("qpdf").unwrap())[1];
    let trailer = objects.get("trailer").unwrap().get("value").unwrap();
    let catalog = resolve(objects, trailer.get("/Root").unwrap());
    let form = resolve(objects, catalog.get("/AcroForm").unwrap());
    let roots = array(resolve(objects, form.get("/Fields").unwrap()));
    assert_eq!(text(form.get("/DA").unwrap()), "u:/Helv 12 Tf 0 g");
    let fonts = resolve(
        objects,
        resolve(objects, form.get("/DR").unwrap())
            .get("/Font")
            .unwrap(),
    );
    assert_eq!(
        text(
            resolve(objects, fonts.get("/Helv").unwrap())
                .get("/BaseFont")
                .unwrap()
        ),
        "/Helvetica"
    );
    let mut pages = Vec::new();
    let mut image = None;
    for page in array(report.get("pages").unwrap()) {
        let page_ref = page.get("object").unwrap();
        let page = resolve(objects, page_ref);
        let resources = resolve(objects, page.get("/Resources").unwrap());
        let current_image = resolve(objects, resources.get("/XObject").unwrap())
            .get("/Im")
            .unwrap();
        assert_eq!(*image.get_or_insert(current_image), current_image);
        let mut values = Vec::new();
        for widget_ref in array(resolve(objects, page.get("/Annots").unwrap())) {
            let mut field = resolve(objects, widget_ref);
            if field.get("/Subtype").map(text).as_deref() != Some("/Widget") {
                continue;
            }
            assert_eq!(field.get("/P"), Some(page_ref));
            let mut name = Vec::new();
            let mut value = None;
            let mut default = None;
            let mut child = widget_ref;
            loop {
                if let Some(part) = field.get("/T") {
                    name.insert(0, text(part).trim_start_matches("u:").to_owned());
                }
                if value.is_none() {
                    value = field.get("/V").map(text);
                }
                if default.is_none() {
                    default = field.get("/DV").map(text);
                }
                let Some(parent) = field.get("/Parent") else {
                    break;
                };
                field = resolve(objects, parent);
                assert!(array(resolve(objects, field.get("/Kids").unwrap())).contains(child));
                child = parent;
            }
            assert!(roots.contains(child));
            assert_eq!(default.as_deref(), Some("u:default"));
            values.push((name.join("."), value.unwrap()));
        }
        pages.push(values);
    }
    pages
}

#[test]
fn duplicated_page_fields_are_independently_fillable() {
    // Recorded native PDFtk naming, including a reserved numeric parent and
    // multiple widgets of the same field on both original and repeated pages.
    for (kind, range, names) in [
        ("plain", "1 1", vec![vec!["field1"], vec!["1.field1"]]),
        (
            "nested",
            "1 1 1",
            vec![
                vec!["person.field1"],
                vec!["1.person.field1"],
                vec!["2.person.field1"],
            ],
        ),
        ("numeric", "1 1", vec![vec!["1.field1"], vec!["2.1.field1"]]),
        (
            "shared",
            "1 1 2 2",
            vec![
                vec!["field1", "field1"],
                vec!["1.field1", "1.field1"],
                vec!["field1", "field1"],
                vec!["1.field1", "1.field1"],
            ],
        ),
        (
            "distinct",
            "4 2 2 1",
            vec![
                vec!["field4"],
                vec!["field2"],
                vec!["1.field2"],
                vec!["field1"],
            ],
        ),
    ] {
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            &form_pdf(kind),
            &Default::default(),
        ))
        .unwrap();
        let mut values = Vec::new();
        for name in names.iter().flatten() {
            if !values.iter().any(|(key, _)| key == name) {
                values.push((*name, ["FIRST", "SECOND", "THIRD", "FOURTH"][values.len()]));
            }
        }
        let fields: String = values
            .iter()
            .map(|(name, value)| format!("<field name=\"{name}\"><value>{value}</value></field>"))
            .collect();
        let answers = format!("<xfdf><fields>{fields}</fields></xfdf>");
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/answers.xfdf",
            answers.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!("pdftk in.pdf cat {range} output duplicated.pdf"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{kind}: {result:?}");
        assert!(!result.used_typescript_bridge);
        let expected: Vec<Vec<_>> = names
            .iter()
            .map(|page| {
                page.iter()
                    .map(|name| ((*name).to_owned(), "u:initial".to_owned()))
                    .collect()
            })
            .collect();
        assert_eq!(widgets(&mut shell, "duplicated.pdf"), expected, "{kind}");
        let result = shell
            .exec("pdftk duplicated.pdf fill_form answers.xfdf output filled.pdf")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{kind}: {result:?}");
        assert!(!result.used_typescript_bridge);
        let expected: Vec<Vec<_>> = names
            .iter()
            .map(|page| {
                page.iter()
                    .map(|name| {
                        (
                            (*name).to_owned(),
                            format!(
                                "u:{}",
                                values.iter().find(|(key, _)| key == name).unwrap().1
                            ),
                        )
                    })
                    .collect()
            })
            .collect();
        assert_eq!(widgets(&mut shell, "filled.pdf"), expected, "{kind}");
    }
}
