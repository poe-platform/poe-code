use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{fmt::Write, sync::Arc};

#[test]
fn missing_helvetica_encoding_preserves_reports_and_selection() {
    let pdf = include_bytes!("fixtures/pdffonts-mixed.pdf");
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/mixed.pdf",
        pdf,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded Poppler report for the unembedded Type1 font with no /Encoding.
    let helvetica = "Helvetica                            Type 1            Standard         no  no  no      11  0";
    for (flags, first, second) in [
        ("", true, true),
        ("-f 1 -l 2", true, true),
        ("-f 1 -l 1", true, false),
        ("-f 2", false, true),
    ] {
        let result = shell.exec(&format!("pdffonts {flags} mixed.pdf")).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
        let rows: Vec<_> = result.stdout.lines().skip(2).collect();
        assert_eq!(rows.len(), usize::from(first) + usize::from(second));
        if first {
            assert!(rows[0].starts_with("PCJENN+SofiaPro-Regular"));
            assert!(rows[0].ends_with("Identity-H       yes yes no       5  0"));
        }
        if second {
            assert_eq!(*rows.last().unwrap(), helvetica, "{flags}");
        }
        let subst = shell
            .exec(&format!("pdffonts -subst {flags} mixed.pdf"))
            .unwrap();
        assert_eq!(subst.exit_code, 0, "{}", subst.stderr);
        assert!(subst.stderr.is_empty());
        assert_eq!(
            subst.stdout.lines().skip(2).collect::<Vec<_>>(),
            if second {
                vec![
                    "Helvetica                                11  0 [unresolved]                         [unresolved]",
                ]
            } else {
                vec![]
            }
        );
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/mixed.pdf",
            &Default::default()
        ))
        .unwrap(),
        pdf
    );
}

#[test]
fn standard_type1_defaults_do_not_override_other_encodings() {
    let mut cases = Vec::new();
    for font in [
        "Helvetica",
        "Helvetica-Bold",
        "Helvetica-Oblique",
        "Helvetica-BoldOblique",
        "Times-Roman",
        "Times-Bold",
        "Times-Italic",
        "Times-BoldItalic",
        "Courier",
        "Courier-Bold",
        "Courier-Oblique",
        "Courier-BoldOblique",
    ] {
        cases.push((format!("/Subtype /Type1 /BaseFont /{font}"), "Standard"));
    }
    for (fields, expected) in [
        ("/Subtype /Type1 /BaseFont /Symbol", "Builtin"),
        ("/Subtype /Type1 /BaseFont /ZapfDingbats", "Builtin"),
        ("/Subtype /Type1 /BaseFont /CustomFont", "Builtin"),
        ("/Subtype /TrueType /BaseFont /Helvetica", "Builtin"),
        ("/Subtype /Type3 /BaseFont /Helvetica", "Builtin"),
        (
            "/Subtype /Type1 /BaseFont /Helvetica /FontDescriptor << /FontFile 5 0 R >>",
            "Builtin",
        ),
        (
            "/Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding",
            "WinAnsi",
        ),
        (
            "/Subtype /Type1 /BaseFont /Helvetica /Encoding /MacRomanEncoding",
            "MacRoman",
        ),
        (
            "/Subtype /Type1 /BaseFont /Helvetica /Encoding /StandardEncoding",
            "Standard",
        ),
        (
            "/Subtype /Type1 /BaseFont /Helvetica /Encoding << /Differences [65 /A] >>",
            "Custom",
        ),
    ] {
        cases.push((fields.into(), expected));
    }
    let fs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (fields, expected) in cases {
        let objects = [
            "<< /Type /Catalog /Pages 2 0 R >>".into(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 40 80] /Resources << /Font << /F1 4 0 R >> >> >>".into(),
            format!("<< /Type /Font {fields} >>"),
            "<< /Length 0 >>\nstream\n\nendstream".into(),
        ];
        let mut pdf = "%PDF-1.4\n".to_string();
        let mut offsets = Vec::new();
        for (index, object) in objects.iter().enumerate() {
            offsets.push(pdf.len());
            writeln!(pdf, "{} 0 obj\n{object}\nendobj", index + 1).unwrap();
        }
        let xref = pdf.len();
        writeln!(pdf, "xref\n0 6\n0000000000 65535 f ").unwrap();
        for offset in offsets {
            writeln!(pdf, "{offset:010} 00000 n ").unwrap();
        }
        writeln!(
            pdf,
            "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
        )
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            pdf.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("pdffonts in.pdf").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(result.stderr.is_empty());
        let row = result.stdout.lines().nth(2).unwrap();
        assert_eq!(row[55..71].trim(), expected, "{fields}: {row}");
    }
}
