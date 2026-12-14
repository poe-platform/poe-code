use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{fmt::Write, sync::Arc};

fn fixture(nested: bool, indirect: bool) -> Vec<u8> {
    let name = if nested { "person.calcA" } else { "calcA" };
    let reset = format!("<< /S /ResetForm /Fields [({name}) (calcB) (unchanged)] /Flags 0 >>");
    let appearance = "0 0 1 rg 0 0 10 10 re f\n";
    let content = "1 0 0 rg 40 40 20 20 re f\n";
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [5 0 R 6 0 R] >> >>".to_owned(),
        "<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Contents 12 0 R /Annots [7 0 R 8 0 R 9 0 R] >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Annots [6 0 R] >>".to_owned(),
        if nested { "<< /T (person) /Kids [7 0 R] >>" } else { "<< /FT /Tx /T (calcA) /V (initial) /DV (default) /Kids [7 0 R] >>" }.to_owned(),
        "<< /Type /Annot /Subtype /Widget /FT /Tx /T (calcB) /V (other) /P 4 0 R /Rect [0 0 10 10] >>".to_owned(),
        format!("<< /Type /Annot /Subtype /Widget /Parent 5 0 R /P 3 0 R /Rect [0 0 10 10] /AP << /N 11 0 R >> {} >>", if nested { "/FT /Tx /T (calcA) /V (initial) /DV (default)" } else { "" }),
        format!("<< /Type /Annot /Subtype /Link /P 3 0 R /Rect [10 10 20 20] /A {} /AA << /E << /S /SubmitForm /Fields [({name})] >> /X << /S /JavaScript /JS ({name}) >> /D << /S /Hide /T ({name}) >> /U << /S /URI /URI (https://example.org/) /Next [10 0 R] >> >> >>", if indirect { "10 0 R" } else { &reset }),
        "<< /Type /Annot /Subtype /Link /P 3 0 R /Rect [20 20 30 30] /A << /S /ResetForm /Fields [7 0 R] /Flags 0 >> >>".to_owned(),
        reset,
        format!("<< /Type /XObject /Subtype /Form /BBox [0 0 10 10] /Resources << >> /Length {} >>\nstream\n{appearance}endstream", appearance.len()),
        format!("<< /Length {} >>\nstream\n{content}endstream", content.len()),
    ];
    let mut pdf = "%PDF-1.7\n".to_owned();
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 {}\n0000000000 65535 f ", objects.len() + 1).unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer << /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        objects.len() + 1
    )
    .unwrap();
    pdf.into_bytes()
}

fn array(value: &Value) -> &[Value] {
    let Value::Array(items) = value else {
        panic!("expected array: {value:?}")
    };
    items
}

fn text(value: &Value) -> String {
    let Value::String(text) = value else {
        panic!("expected string: {value:?}")
    };
    String::from_utf16(text).unwrap()
}

fn resolve<'a>(objects: &'a Value, value: &'a Value) -> &'a Value {
    if let Value::String(_) = value
        && let Some(object) = objects.get(&format!("obj:{}", text(value)))
    {
        return object.get("value").unwrap();
    }
    value
}

fn field_name<'a>(objects: &'a Value, mut field: &'a Value) -> String {
    let mut parts = Vec::new();
    loop {
        field = resolve(objects, field);
        if let Some(name) = field.get("/T") {
            parts.insert(0, text(name).trim_start_matches("u:").to_owned());
        }
        let Some(parent) = field.get("/Parent") else {
            break;
        };
        field = parent;
    }
    parts.join(".")
}

#[test]
fn copied_reset_form_names_follow_their_fields() {
    for nested in [false, true] {
        for indirect in [false, true] {
            for (command, expected) in [
                (
                    "qpdf in.pdf --pages . 1,1,2 -- out.pdf",
                    if nested { "person+1.calcA" } else { "calcA+1" },
                ),
                (
                    "pdftk in.pdf cat 1 1 2 output out.pdf",
                    if nested { "1.person.calcA" } else { "1.calcA" },
                ),
                (
                    "qpdf in.pdf --pages . 1,2 -- out.pdf",
                    if nested { "person.calcA" } else { "calcA" },
                ),
                (
                    "pdftk in.pdf cat 1 2 output out.pdf",
                    if nested { "person.calcA" } else { "calcA" },
                ),
                (
                    "qpdf in.pdf --pages . 1,1 -- out.pdf",
                    if nested { "person+1.calcA" } else { "calcA+1" },
                ),
                (
                    "pdftk in.pdf cat 1 1 output out.pdf",
                    if nested { "1.person.calcA" } else { "1.calcA" },
                ),
                (
                    "qpdf in.pdf --pages . 2,1 -- out.pdf",
                    if nested { "person.calcA" } else { "calcA" },
                ),
                (
                    "pdftk in.pdf cat 2 1 output out.pdf",
                    if nested { "person.calcA" } else { "calcA" },
                ),
                (
                    "qpdf in.pdf out.pdf",
                    if nested { "person.calcA" } else { "calcA" },
                ),
                (
                    "pdftk in.pdf output out.pdf",
                    if nested { "person.calcA" } else { "calcA" },
                ),
            ] {
                let fs = Arc::new(MemoryVfs::new());
                let input = fixture(nested, indirect);
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/in.pdf",
                    &input,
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
                let result = shell.exec(command).unwrap();
                assert_eq!(result.exit_code, 0, "{command}: {result:?}");
                assert!(!result.used_typescript_bridge);
                let result = shell.exec("qpdf out.pdf --json").unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
                let report = json::parse(result.stdout.as_bytes(), Default::default()).unwrap();
                let objects = &array(report.get("qpdf").unwrap())[1];
                let pages = array(report.get("pages").unwrap());
                let original = if nested { "person.calcA" } else { "calcA" };
                for (index, page) in pages.iter().enumerate() {
                    let page = resolve(objects, page.get("object").unwrap());
                    let annots = array(resolve(objects, page.get("/Annots").unwrap()));
                    if annots.len() == 1 {
                        continue;
                    }
                    let name = if index == 0 { original } else { expected };
                    assert_eq!(field_name(objects, &annots[0]), name);
                    let link = resolve(objects, &annots[1]);
                    let action = resolve(objects, link.get("/A").unwrap());
                    assert_eq!(action.get("/Flags"), Some(&Value::Number(0.)));
                    let targets: Vec<_> = array(resolve(objects, action.get("/Fields").unwrap()))
                        .iter()
                        .map(text)
                        .collect();
                    assert_eq!(
                        targets,
                        [format!("u:{name}"), "u:calcB".into(), "u:unchanged".into()],
                        "{command}, nested={nested}, indirect={indirect}, page={index}"
                    );
                    let direct = resolve(objects, resolve(objects, &annots[2]).get("/A").unwrap());
                    assert_eq!(
                        field_name(objects, &array(direct.get("/Fields").unwrap())[0]),
                        name
                    );
                    let extra = link.get("/AA").unwrap();
                    assert_eq!(
                        text(&array(extra.get("/E").unwrap().get("/Fields").unwrap())[0]),
                        format!("u:{original}")
                    );
                    assert_eq!(
                        text(extra.get("/X").unwrap().get("/JS").unwrap()),
                        format!("u:{original}")
                    );
                    assert_eq!(
                        text(extra.get("/D").unwrap().get("/T").unwrap()),
                        format!("u:{original}")
                    );
                    let next = resolve(
                        objects,
                        &array(extra.get("/U").unwrap().get("/Next").unwrap())[0],
                    );
                    assert_eq!(
                        text(&array(resolve(objects, next.get("/Fields").unwrap()))[0]),
                        format!("u:{name}")
                    );
                    if nested && indirect && pages.len() == 3 {
                        for (file, number, prefix) in
                            [("in.pdf", 1, "before"), ("out.pdf", index + 1, "after")]
                        {
                            let result = shell.exec(&format!("pdftoppm -r 18 -png -singlefile -f {number} -l {number} {file} {prefix}")).unwrap();
                            assert_eq!(result.exit_code, 0, "{result:?}");
                        }
                        let before = run_fuse_future(read_fuse_file(
                            &fs.fuse(),
                            b"/before.png",
                            &Default::default(),
                        ))
                        .unwrap();
                        let after = run_fuse_future(read_fuse_file(
                            &fs.fuse(),
                            b"/after.png",
                            &Default::default(),
                        ))
                        .unwrap();
                        assert_eq!(before, after, "page appearance: {command}/{index}");
                    }
                }
                let original_bytes =
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                        .unwrap();
                assert_eq!(original_bytes, input);
            }
        }
    }
}

#[test]
fn invalid_reset_form_page_selection_preserves_files() {
    let fs = Arc::new(MemoryVfs::new());
    let input = fixture(true, true);
    for (path, bytes) in [
        (b"/in.pdf".as_slice(), input.as_slice()),
        (b"/out.pdf", b"KEEP".as_slice()),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for command in [
        "qpdf in.pdf --pages . 1,1,3 -- out.pdf",
        "pdftk in.pdf cat 1 1 3 output out.pdf",
    ] {
        let result = shell.exec(command).unwrap();
        assert_ne!(result.exit_code, 0, "{command}");
        assert!(result.stdout.is_empty());
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"KEEP"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
    }
}
