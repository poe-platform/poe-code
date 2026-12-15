use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use std::fmt::Write;

fn form(name: &str, value: &str) -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /DA (/Helv 12 Tf) /DR << /Font << /Helv 5 0 R >> >> >> >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 260 180] /Resources << >> /Annots [4 0 R] >>".to_owned(),
        format!("<< /Type /Annot /Subtype /Widget /FT /Tx /T {name} /V {value} /Rect [20 60 240 100] >>"),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>".to_owned(),
    ];
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut offsets = vec![];
    for (index, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", index + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 6\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn unicode_names_and_values_export_valid_text_strings_and_fill_existing_widgets() {
    for (name, value, expected_name, expected_value, unicode_token) in [
        (
            "(sample)",
            "(caf\\351 \\240 & note)",
            "sample",
            "café € & note",
            "<FEFF00630061006600E9002020AC002000260020006E006F00740065>",
        ),
        (
            "(caf\\351)",
            "(NEW)",
            "café",
            "NEW",
            "<FEFF00630061006600E9>",
        ),
        ("<FEFF67714EAC>", "(NEW)", "東京", "NEW", "<FEFF67714EAC>"),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let source = form(name, value);
        let target = form(name, "(OLD)");
        for (path, bytes) in [
            (b"/source".as_slice(), source.as_slice()),
            (b"/target", target.as_slice()),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        let exported = shell
            .exec("pdftk /source generate_fdf output /data")
            .unwrap();
        assert_eq!(exported.exit_code, 0, "{exported:?}");
        let data =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/data", &Default::default())).unwrap();
        let data = String::from_utf8(data).unwrap();
        assert!(data.contains(unicode_token), "{expected_name}: {data}");
        let filled = shell
            .exec("pdftk /target fill_form /data output /filled uncompress")
            .unwrap();
        assert_eq!(filled.exit_code, 0, "{filled:?}");
        let report = shell.exec("pdftk /filled dump_data_fields_utf8").unwrap();
        assert_eq!(report.stdout.matches("FieldName:").count(), 1, "{report:?}");
        assert!(
            report
                .stdout
                .contains(&format!("FieldName: {expected_name}\n")),
            "{report:?}"
        );
        assert!(
            report
                .stdout
                .contains(&format!("FieldValue: {expected_value}\n")),
            "{report:?}"
        );
        if expected_value == "NEW" {
            let output =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/filled", &Default::default()))
                    .unwrap();
            assert!(String::from_utf8_lossy(&output).contains("(NEW) Tj"));
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/source", &Default::default())).unwrap(),
            source
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/target", &Default::default())).unwrap(),
            target
        );
    }
}

#[test]
fn unicode_values_export_without_appearance_font_support() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let input = form(
        "(sample)",
        "<FEFF67714EACD83DDE000020002800780029005C000D000A>",
    );
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/source",
        &input,
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("pdftk /source generate_fdf").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(
        result
            .stdout
            .contains("/V <FEFF67714EACD83DDE000020002800780029005C000D000A>"),
        "{result:?}"
    );
}
