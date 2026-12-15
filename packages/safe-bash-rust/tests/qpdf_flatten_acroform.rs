use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{fmt::Write, sync::Arc};

fn shell(input: &[u8]) -> (Arc<MemoryVfs>, Shell) {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        input,
        &Default::default(),
    ))
    .unwrap();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (fs, shell)
}

#[test]
fn completed_flattening_removes_form_and_fields_without_changing_paint() {
    // Recorded QPDF 12.4.3 outputs: selected /On button appearance and a blank
    // stored text appearance with /NeedAppearances false (not the field value).
    for (input, expected) in [
        (
            include_bytes!("fixtures/qpdf-flatten-button.pdf").as_slice(),
            include_bytes!("fixtures/qpdf-flatten-button-flat.pdf").as_slice(),
        ),
        (
            include_bytes!("fixtures/qpdf-flatten-text.pdf").as_slice(),
            include_bytes!("fixtures/qpdf-flatten-text-flat.pdf").as_slice(),
        ),
    ] {
        let (fs, mut shell) = shell(input);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/expected.pdf",
            expected,
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("qpdf input.pdf --flatten-annotations=all out.pdf")
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        let report = shell
            .exec("qpdf out.pdf --json --json-key=qpdf --json-key=acroform")
            .unwrap();
        assert_eq!(report.exit_code, 0, "{}", report.stderr);
        assert!(
            report.stdout.contains("\"hasacroform\": false"),
            "{}",
            report.stdout
        );
        for obsolete in ["/AcroForm", "/Fields", "/Widget", "/FT"] {
            assert!(
                !report.stdout.contains(obsolete),
                "{obsolete}: {}",
                report.stdout
            );
        }
        for file in ["expected", "out"] {
            let result = shell
                .exec(&format!(
                    "pdftoppm -scale-to 128 -png -singlefile {file}.pdf {file}"
                ))
                .unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        }
        let read =
            |path| run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap();
        assert_eq!(
            read(b"/out.png"),
            read(b"/expected.png"),
            "appearance and page content"
        );
        assert_eq!(read(b"/input.pdf"), input, "source remains unchanged");
    }
}

fn form(need_appearances: bool, appearance: &str) -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /AcroForm 7 0 R >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R 8 0 R] /Count 2 >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Annots [4 0 R] >>".to_owned(),
        "<< /Type /Annot /Subtype /Widget /FT /Btn /T (painted) /Rect [10 10 20 20] /F 4 /AP << /N 6 0 R >> >>".to_owned(),
        format!("<< /Type /Annot /Subtype /Widget /FT /Tx /T (retained) /V (value) /Rect [10 10 20 20] {appearance} >>"),
        "<< /Type /XObject /Subtype /Form /BBox [0 0 10 10] /Resources << >> /Length 0 >>\nstream\n\nendstream".to_owned(),
        format!("<< /Fields [4 0 R 5 0 R] /NeedAppearances {need_appearances} >>"),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Annots [5 0 R] >>".to_owned(),
    ];
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut offsets = vec![];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 9\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer << /Size 9 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn retained_widgets_on_later_pages_keep_the_form() {
    for (stale, appearance, expected_widgets) in [(false, "", 1), (true, "/AP << /N 6 0 R >>", 2)] {
        let (_, mut shell) = shell(&form(stale, appearance));
        for mode in ["all", "print", "screen"] {
            let result = shell
                .exec(&format!(
                    "qpdf input.pdf --flatten-annotations={mode} out.pdf"
                ))
                .unwrap();
            assert_eq!(
                result.exit_code,
                if stale { 3 } else { 0 },
                "{}",
                result.stderr
            );
            let report = shell
                .exec("qpdf out.pdf --json --json-key=qpdf --json-key=acroform")
                .unwrap();
            assert_eq!(report.exit_code, 0, "{}", report.stderr);
            assert!(
                report.stdout.contains("\"hasacroform\": true"),
                "{}",
                report.stdout
            );
            assert_eq!(
                report.stdout.matches("\"/Annots\"").count(),
                expected_widgets,
                "{mode}, stale={stale}"
            );
            assert!(report.stdout.contains("u:retained"));
            assert!(report.stdout.contains("u:value"));
        }
    }
}
