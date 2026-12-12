use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use std::fmt::Write;

fn input(name: &str, font: &str, key: &str, shared: bool) -> Vec<u8> {
    let da = if name == "A" {
        format!("/{key} 12 Tf 0 g")
    } else {
        format!("/{key} 17 Tf 0.2 0.3 0.4 rg")
    };
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /AcroForm 3 0 R >>".to_owned(),
        format!(
            "<< /Type /Pages /Kids [{}] /Count {} >>",
            if shared { "4 0 R 8 0 R" } else { "4 0 R" },
            if shared { 2 } else { 1 }
        ),
        format!("<< /Fields [5 0 R] /DA ({da}) /DR << /Font << /{key} 6 0 R >> >> >>"),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 120] /Resources << >> /Annots [7 0 R] >>"
            .to_owned(),
        format!(
            "<< /FT /Tx /T ({name}) /Kids [{}] {} >>",
            if shared { "7 0 R 9 0 R" } else { "7 0 R" },
            if key == "F2" {
                format!("/DA ({da})")
            } else {
                String::new()
            }
        ),
        format!("<< /Type /Font /Subtype /Type1 /BaseFont /{font} >>"),
        "<< /Type /Annot /Subtype /Widget /Parent 5 0 R /P 4 0 R /Rect [10 30 230 80] >>"
            .to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 120] /Resources << >> /Annots [9 0 R] >>"
            .to_owned(),
        "<< /Type /Annot /Subtype /Widget /Parent 5 0 R /P 8 0 R /Rect [10 30 230 80] >>"
            .to_owned(),
    ];
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut offsets = vec![];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 10\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer\n<< /Size 10 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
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
fn appearances(shell: &mut Shell, path: &str) -> Vec<(String, String, String)> {
    let report = run(
        shell,
        &format!("qpdf {path} --json --json-key=pages --json-key=qpdf"),
    );
    let report = json::parse(report.as_bytes(), Default::default()).unwrap();
    let objects = &array(report.get("qpdf").unwrap())[1];
    array(report.get("pages").unwrap())
        .iter()
        .map(|page| {
            let page = resolve(objects, page.get("object").unwrap());
            let widget = resolve(
                objects,
                &array(resolve(objects, page.get("/Annots").unwrap()))[0],
            );
            let field = resolve(objects, widget.get("/Parent").unwrap());
            let value = text(field.get("/V").unwrap());
            let ap = resolve(objects, widget.get("/AP").unwrap());
            let normal = ap.get("/N").unwrap();
            let stream = resolve(objects, normal);
            let resources = resolve(objects, stream.get("/Resources").unwrap());
            let fonts = resolve(objects, resources.get("/Font").unwrap());
            let font = resolve(objects, fonts.get("/F1").unwrap());
            let number = text(normal).split_whitespace().next().unwrap().to_owned();
            let paint = run(
                shell,
                &format!("qpdf {path} --show-object={number} --filtered-stream-data"),
            );
            (text(font.get("/BaseFont").unwrap()), value, paint)
        })
        .collect()
}

#[test]
fn assembled_forms_keep_fonts_sizes_colors_and_values() {
    for key in ["F1", "F2"] {
        for shared in [false, true] {
            let (mut shell, fs) = Shell::with_memory_fs();
            for (path, bytes) in [
                (b"/a".as_slice(), input("A", "Helvetica", "F1", shared)),
                (b"/b".as_slice(), input("B", "Courier", key, shared)),
                (b"/answers".as_slice(), b"A=Hello\nB=Hello".to_vec()),
            ] {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    path,
                    &bytes,
                    &Default::default(),
                ))
                .unwrap();
            }
            run(&mut shell, "pdftk /a fill_form /answers output /first");
            run(&mut shell, "pdftk /b fill_form /answers output /second");
            let mut expected = appearances(&mut shell, "/first");
            let second = appearances(&mut shell, "/second");
            assert_eq!(second[0].0, "/Courier", "isolated font resolution");
            assert!(second[0].2.contains("/F1 17 Tf"));
            assert!(second[0].2.contains("0.2 0.3 0.4 rg"));
            expected.extend(second);
            run(&mut shell, "pdftk /first /second cat output /filled-first");
            assert_eq!(appearances(&mut shell, "/filled-first"), expected);
            run(&mut shell, "pdftk /a /b cat output /merged");
            let resources = run(&mut shell, "qpdf /merged --json --json-key=qpdf");
            assert!(
                resources.contains("/Courier"),
                "later font must remain in the assembled graph"
            );
            run(
                &mut shell,
                "pdftk /merged fill_form /answers output /filled",
            );
            assert_eq!(
                appearances(&mut shell, "/filled"),
                expected,
                "key={key}, shared={shared}"
            );
        }
    }
}
