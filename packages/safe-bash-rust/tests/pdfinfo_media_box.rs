use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{fmt::Write, sync::Arc};

fn pdf(media: &str, crop: &str, two_pages: bool) -> Vec<u8> {
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        if two_pages {
            "<< /Type /Pages /Kids [4 0 R 3 0 R] /Count 2 >>"
        } else {
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"
        }
        .to_owned(),
        format!("<< /Type /Page /Parent 2 0 R /MediaBox [{media}] {crop} >>"),
    ];
    if two_pages {
        objects.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>".into());
    }
    let mut pdf = "%PDF-1.4\n".to_owned();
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
    pdf.into_bytes()
}

fn check_boxes(media: &str, crop: &str, expected_media: &str, expected_crop: &str, size: &str) {
    let fs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (flags, two_pages, prefix, size_label) in [
        ("-box", false, "", "Page size:       "),
        ("-box -f 1", false, "", "Page size:       "),
        ("-box -f 2 -l 2", true, "Page    2 ", "Page    2 size:  "),
    ] {
        let bytes = pdf(media, crop, two_pages);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec(&format!("pdfinfo {flags} /in.pdf")).unwrap();
        assert_eq!(result.exit_code, 0, "{flags}: {result:?}");
        assert_eq!(result.stderr, "", "{flags}");
        assert!(!result.used_typescript_bridge);
        assert!(
            result.stdout.contains(&format!("{size_label}{size} pts\n")),
            "{flags}: {}",
            result.stdout
        );
        let width = if prefix.is_empty() { 17 } else { 21 };
        let expected = [("MediaBox", expected_media), ("CropBox", expected_crop)].map(
            |(name, coordinates)| {
                let label = format!("{prefix}{name}:");
                format!("{label:<width$}{coordinates}")
            },
        );
        let actual: Vec<_> = result
            .stdout
            .lines()
            .filter(|line| line.contains("MediaBox:") || line.contains("CropBox:"))
            .collect();
        assert_eq!(actual, expected, "{flags}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            bytes,
            "{flags} changed the input PDF"
        );
    }
}

#[test]
fn reports_negative_media_origin_and_crop_dimensions() {
    check_boxes(
        "-20 -10 100 70",
        "/CropBox [-10 0 90 60]",
        "  -20.00   -10.00   100.00    70.00",
        "  -10.00     0.00    90.00    60.00",
        "100 x 60",
    );
}

#[test]
fn preserves_zero_origin_box_formatting() {
    check_boxes(
        "0 0 120 80",
        "/CropBox [10 10 110 70]",
        "    0.00     0.00   120.00    80.00",
        "   10.00    10.00   110.00    70.00",
        "100 x 60",
    );
}

#[test]
fn defaults_crop_to_shifted_media_without_changing_page_dimensions() {
    check_boxes(
        "-20 -10 100 70",
        "",
        "  -20.00   -10.00   100.00    70.00",
        "  -20.00   -10.00   100.00    70.00",
        "120 x 80",
    );
}
