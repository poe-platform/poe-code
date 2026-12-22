use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{fmt::Write, sync::Arc};

fn rows(pdf: &[u8], flags: &str) -> Vec<String> {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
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
    let result = shell.exec(&format!("pdffonts {flags} /in.pdf")).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(result.stderr.is_empty(), "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
        pdf
    );
    result.stdout.lines().skip(2).map(str::to_owned).collect()
}

#[test]
fn selected_form_appearances_exclude_unused_default_fonts() {
    // Recorded Poppler rows for the PDFBox form and its PDFtk-java 3.3.3
    // flattened output (empty /Fields, retained /DR). Object identity matters:
    // all seven Helvetica dictionaries must survive despite identical names.
    for (pdf, ids) in [
        (
            include_bytes!("../../pdf-ast/src/fixtures/pdfbox-acroforms-rotation.pdf").as_slice(),
            [18, 91, 86, 87, 88, 89, 90],
        ),
        (
            include_bytes!("fixtures/pdffonts-acroform-flattened.pdf").as_slice(),
            [48, 11, 68, 74, 71, 80, 77],
        ),
    ] {
        let expected = ids.map(|id| {
            format!("Helvetica                            Type 1            Custom           no  no  no  {id:>6}  0")
        });
        assert_eq!(rows(pdf, "-f 2 -l 2"), expected);
    }
}

#[test]
fn page_and_appearance_resources_determine_fonts_not_acroform_defaults() {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /AcroForm 11 0 R >>",
        "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 40 80] >>",
        "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 6 0 R >> >> >>",
        "<< /Type /Page /Parent 2 0 R /Annots [5 0 R] /Resources << >> >>",
        "<< /Type /Annot /Subtype /Widget /Rect [0 0 40 80] /FT /Tx /T (field) /AP << /N 7 0 R /R 7 0 R /D << /On 8 0 R >> >> >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>",
        "<< /Type /XObject /Subtype /Form /BBox [0 0 40 80] /Resources << /Font << /F1 9 0 R >> >> /Length 0 >>\nstream\n\nendstream",
        "<< /Type /XObject /Subtype /Form /BBox [0 0 40 80] /Resources << /XObject << /Nested 7 0 R >> >> /Length 0 >>\nstream\n\nendstream",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /ZapfDingbats >>",
        "<< /Fields [5 0 R] /DR << /Font << /Helv 9 0 R /ZaDb 10 0 R >> >> >>",
    ];
    let mut pdf = "%PDF-1.4\n".to_string();
    let mut offsets = Vec::new();
    for (index, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", index + 1).unwrap();
    }
    let xref = pdf.len();
    let size = objects.len() + 1;
    writeln!(pdf, "xref\n0 {size}\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Size {size} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
    )
    .unwrap();
    let courier = "Courier                              Type 1            Standard         no  no  no       6  0";
    let helvetica = "Helvetica                            Type 1            Standard         no  no  no       9  0";
    assert_eq!(rows(pdf.as_bytes(), "-f 2 -l 2"), [helvetica]);
    assert_eq!(rows(pdf.as_bytes(), "-f 1 -l 1"), [courier]);
    assert_eq!(rows(pdf.as_bytes(), ""), [courier, helvetica]);
}
