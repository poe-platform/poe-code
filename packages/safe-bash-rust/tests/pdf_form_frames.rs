use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use std::fmt::Write;

fn input(rotation: i32, choice: bool, frame: &str, widget: &str) -> Vec<u8> {
    let field = if choice {
        "/FT /Ch /Ff 2097152 /Opt [(FINAL VALUE WWWW) (A,B)] /V [(FINAL VALUE WWWW) (A,B)] /I [0 1]"
    } else {
        "/FT /Tx /V (FINAL VALUE WWWW)"
    };
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /NeedAppearances true /DA (/Selected 12 Tf) /DR << /Font << /Selected 5 0 R >> >> >> >>".into(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Rotate {rotation} /Annots [6 0 R] /Resources << >> >>"),
        format!("<< /T (field) {field} /Kids [6 0 R] >>"),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>".into(),
        format!("<< /Type /Annot /Subtype /Widget /Parent 4 0 R /P 3 0 R /F 4 /Rect [30 50 270 80] /AP << /N 7 0 R >> {widget} >>"),
        format!("<< /Type /XObject /Subtype /Form {frame} /Resources << /Font << /F1 5 0 R >> >> /Length 0 >>\nstream\nendstream"),
        "[10 20 250 50]".into(),
        "[0 -1 1 0 0 300]".into(),
    ];
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut offsets = vec![];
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
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        objects.len() + 1
    )
    .unwrap();
    pdf.into_bytes()
}

fn shell(bytes: &[u8]) -> Shell {
    let (shell, fs) = Shell::with_memory_fs();
    for (path, bytes) in [
        (b"/in.pdf".as_slice(), bytes),
        (b"/value.xfdf", b"<xfdf><fields><field name=\"field\"><value>FINAL VALUE WWWW</value><value>A,B</value></field></fields></xfdf>".as_slice()),
    ] {
        run_fuse_future(write_fuse_file(&fs.fuse(), path, bytes, &Default::default())).unwrap();
    }
    shell
}

fn run(shell: &mut Shell, command: &str) -> String {
    let result = shell.exec(command).unwrap();
    assert_eq!(
        (result.exit_code, result.stderr.as_str()),
        (0, ""),
        "{command}"
    );
    result.stdout
}

fn text(value: &Value) -> String {
    let Value::String(value) = value else {
        panic!("{value:?}")
    };
    String::from_utf16_lossy(value)
}

fn array(value: &Value) -> &[Value] {
    let Value::Array(value) = value else {
        panic!("{value:?}")
    };
    value
}

fn resolve<'a>(objects: &'a Value, value: &'a Value) -> &'a Value {
    if let Value::String(_) = value
        && let Some(object) = objects.get(&format!("obj:{}", text(value)))
    {
        return object
            .get("value")
            .unwrap_or_else(|| object.get("stream").unwrap().get("dict").unwrap());
    }
    value
}

fn appearance(shell: &mut Shell, file: &str, choice: bool) -> (Vec<f64>, Vec<f64>, String) {
    let report = run(
        shell,
        &format!("qpdf {file} --json --json-key=qpdf --json-key=pages"),
    );
    let report = json::parse(report.as_bytes(), Default::default()).unwrap();
    let objects = &array(report.get("qpdf").unwrap())[1];
    let page = resolve(
        objects,
        array(report.get("pages").unwrap())[0]
            .get("object")
            .unwrap(),
    );
    let widget = resolve(objects, &array(page.get("/Annots").unwrap())[0]);
    let parent_ref = widget.get("/Parent").unwrap();
    let field = resolve(objects, parent_ref);
    assert_eq!(text(field.get("/T").unwrap()), "u:field");
    assert_eq!(
        resolve(objects, &array(field.get("/Kids").unwrap())[0]),
        widget
    );
    assert_eq!(resolve(objects, widget.get("/P").unwrap()), page);
    if choice {
        assert_eq!(
            array(field.get("/V").unwrap())
                .iter()
                .map(text)
                .collect::<Vec<_>>(),
            ["u:FINAL VALUE WWWW", "u:A,B"]
        );
        assert_eq!(
            array(field.get("/I").unwrap()),
            [Value::Number(0.), Value::Number(1.)]
        );
    } else {
        assert_eq!(text(field.get("/V").unwrap()), "u:FINAL VALUE WWWW");
    }
    let ap = resolve(objects, widget.get("/AP").unwrap());
    let reference = text(ap.get("/N").unwrap());
    let normal = resolve(objects, ap.get("/N").unwrap());
    let font = resolve(objects, normal.get("/Resources").unwrap())
        .get("/Font")
        .unwrap();
    let font = resolve(objects, resolve(objects, font).get("/F1").unwrap());
    assert_eq!(text(font.get("/BaseFont").unwrap()), "/Courier");
    let numbers = |key| {
        array(normal.get(key).unwrap())
            .iter()
            .map(|v| {
                let Value::Number(n) = v else { panic!("{v:?}") };
                *n
            })
            .collect()
    };
    let paint = run(
        shell,
        &format!(
            "qpdf {file} --show-object={} --filtered-stream-data",
            reference.split_whitespace().next().unwrap()
        ),
    );
    (numbers("/BBox"), numbers("/Matrix"), paint)
}

#[test]
fn fill_and_generate_preserve_rotated_text_and_choice_frames() {
    for choice in [false, true] {
        for (rotation, matrix) in [
            (0, [1., 0., 0., 1., 0., 0.]),
            (90, [0., -1., 1., 0., 0., 300.]),
            (180, [-1., 0., 0., -1., 300., 200.]),
            (270, [0., 1., -1., 0., 200., 0.]),
        ] {
            let mut shell = shell(&input(rotation, choice, "/BBox [0 0 240 30]", ""));
            run(&mut shell, "qpdf /in.pdf --flatten-rotation /rotated.pdf");
            for command in [
                "pdftk /rotated.pdf fill_form /value.xfdf output /out.pdf uncompress",
                "qpdf /rotated.pdf --generate-appearances /out.pdf",
                "qpdf /in.pdf --flatten-rotation --generate-appearances /out.pdf",
            ] {
                run(&mut shell, command);
                let (bbox, actual, paint) = appearance(&mut shell, "/out.pdf", choice);
                assert_eq!(bbox, [0., 0., 240., 30.], "{command}, rotation={rotation}");
                assert_eq!(actual, matrix, "{command}, rotation={rotation}");
                assert!(paint.contains("/F1 12 Tf"), "{paint}");
                assert!(
                    paint.contains(if choice {
                        "46494e414c2056414c55452057575757"
                    } else {
                        "(FINAL VALUE WWWW)"
                    }),
                    "{paint}"
                );
            }
            // Filling on either side of rotation flattening must give the same
            // frame and paint, independently of the expected matrix above.
            run(
                &mut shell,
                "pdftk /in.pdf fill_form /value.xfdf output /filled.pdf && qpdf /filled.pdf --flatten-rotation /control.pdf",
            );
            assert_eq!(
                appearance(&mut shell, "/control.pdf", choice),
                appearance(&mut shell, "/out.pdf", choice)
            );
        }
    }
}

#[test]
fn explicit_widget_rotation_overrides_existing_frame_including_zero() {
    for (rotation, bbox, matrix) in [
        (0, [0., 0., 240., 30.], [1., 0., 0., 1., 0., 0.]),
        (90, [0., 0., 30., 240.], [0., 1., -1., 0., 240., 0.]),
        (180, [0., 0., 240., 30.], [-1., 0., 0., -1., 240., 30.]),
        (-90, [0., 0., 30., 240.], [0., -1., 1., 0., 0., 30.]),
    ] {
        let mut shell = shell(&input(
            0,
            false,
            "/BBox [10 20 70 100] /Matrix [2 0 0 2 5 6]",
            &format!("/MK << /R {rotation} >>"),
        ));
        run(
            &mut shell,
            "pdftk /in.pdf fill_form /value.xfdf output /out.pdf",
        );
        let (actual_bbox, actual_matrix, _) = appearance(&mut shell, "/out.pdf", false);
        assert_eq!(actual_bbox, bbox);
        assert_eq!(actual_matrix, matrix);
    }
}

#[test]
fn existing_frames_support_nonzero_origins_and_indirect_geometry() {
    for (frame, expected_matrix) in [
        (
            "/BBox [10 20 250 50] /Matrix [0 -1 1 0 0 300]",
            [0., -1., 1., 0., 0., 300.],
        ),
        ("/BBox 8 0 R /Matrix 9 0 R", [0., -1., 1., 0., 0., 300.]),
        ("/BBox 8 0 R", [1., 0., 0., 1., 0., 0.]),
        (
            "/BBox 8 0 R /Matrix [2 0.5 0.25 3 7 11]",
            [2., 0.5, 0.25, 3., 7., 11.],
        ),
    ] {
        let mut shell = shell(&input(0, false, frame, "/MK << /BG [1] >>"));
        run(&mut shell, "qpdf /in.pdf --generate-appearances /out.pdf");
        let (bbox, matrix, paint) = appearance(&mut shell, "/out.pdf", false);
        assert_eq!(bbox, [10., 20., 250., 50.]);
        assert_eq!(matrix, expected_matrix);
        assert!(paint.starts_with("1 0 0 1 10 20 cm\n"), "{paint}");
    }
}

#[test]
fn absent_or_invalid_frames_fall_back_to_widget_rectangle() {
    for frame in [
        "",
        "/BBox [0 0 0 20]",
        "/BBox [0 0 -10 20]",
        "/BBox [0 0 10]",
        "/BBox [0 0 10 20 30]",
        "/BBox [0 0 /bad 20]",
        "/BBox [0 0 10 20] /Matrix [1 0 0 0 0 0]",
        "/BBox [0 0 10 20] /Matrix [1 0 0 1 0]",
        "/BBox [0 0 10 20] /Matrix [1 0 0 1 0 /bad]",
    ] {
        let mut shell = shell(&input(0, false, frame, ""));
        run(&mut shell, "qpdf /in.pdf --generate-appearances /out.pdf");
        let (bbox, matrix, _) = appearance(&mut shell, "/out.pdf", false);
        assert_eq!(bbox, [0., 0., 240., 30.], "{frame}");
        assert_eq!(matrix, [1., 0., 0., 1., 0., 0.], "{frame}");
    }
}
