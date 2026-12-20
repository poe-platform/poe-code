use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use std::fmt::Write;

fn form() -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R 5 0 R 6 0 R] >> >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << >> /Annots [5 0 R 6 0 R] >>".into(),
        "<< /FT /Tx /T (name) /V (Alice) /DV (Default) >>".into(),
        "<< /Type /Annot /Subtype /Widget /FT /Btn /T (agree) /V /Off /DV /Off /AS /Off /Rect [10 10 70 30] /AP << /N << /Off 7 0 R /Yes 7 0 R >> >> >>".into(),
        "<< /Type /Annot /Subtype /Widget /FT /Btn /Ff 65536 /T (reset) /Rect [10 40 70 60] /AP << /N 7 0 R >> /MK << /CA (Reset) >> /A << /S /ResetForm /Fields [(name) (agree)] /Flags 0 >> >>".into(),
        "<< /Type /XObject /Subtype /Form /BBox [0 0 60 20] /Length 24 >>\nstream\nq 0.8 g 0 0 60 20 re f Q\nendstream".into(),
    ];
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut offsets = vec![];
    for (index, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", index + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 8\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn valueless_pushbutton_exports_empty_name_and_self_import_preserves_state() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let source = form();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input",
        &source,
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("pdftk /input generate_fdf output /data")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let data = run_fuse_future(read_fuse_file(&fs.fuse(), b"/data", &Default::default())).unwrap();
    let exported = String::from_utf8_lossy(&data);
    for field in [
        "<< /T (name) /V (Alice) >>",
        "<< /T (agree) /V /Off >>",
        "<< /T (reset) /V / >>",
    ] {
        assert!(exported.contains(field), "{exported}");
    }
    let result = shell
        .exec("pdftk /input fill_form /data output /filled uncompress")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let output =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/filled", &Default::default())).unwrap();
    let output = String::from_utf8_lossy(&output);
    let button = output
        .split("endobj")
        .find(|object| object.contains("/T (reset)"))
        .unwrap();
    assert!(!button.contains("/V "), "{button}");
    assert!(!button.contains("/AS "), "{button}");
    for preserved in [
        "/FT /Btn",
        "/Ff 65536",
        "/N 7 0 R",
        "/CA (Reset)",
        "/S /ResetForm",
        "/Fields [ (name) (agree) ]",
    ] {
        assert!(button.contains(preserved), "{button}");
    }
    let checkbox = output
        .split("endobj")
        .find(|object| object.contains("/T (agree)"))
        .unwrap();
    for key in ["/V /Off", "/AS /Off", "/DV /Off"] {
        assert!(checkbox.contains(key), "{checkbox}");
    }
    let name = output
        .split("endobj")
        .find(|object| object.contains("/T (name)"))
        .unwrap();
    assert!(
        name.contains("/V (Alice)") && name.contains("/DV (Default)"),
        "{name}"
    );
    assert!(output.contains("q 0.8 g 0 0 60 20 re f Q"));
    for (path, bytes) in [(b"/input".as_slice(), source), (b"/data", data)] {
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
            bytes
        );
    }
}
