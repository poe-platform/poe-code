use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{fmt::Write, sync::Arc};

fn document(trimmed: bool, stamp: bool) -> Vec<u8> {
    let paint = if stamp {
        "0 0 1 rg 50 40 20 20 re f"
    } else {
        "1 0 0 rg 0 0 120 100 re f 0 1 0 rg 20 20 80 60 re f"
    };
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".into(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 100] /Resources << >> /Contents 4 0 R {} >>",
            if trimmed {
                "/TrimBox [20 20 100 80]"
            } else {
                ""
            }
        ),
        format!("<< /Length {} >>\nstream\n{paint}\nendstream", paint.len()),
    ];
    let mut pdf = "%PDF-1.4\n".to_string();
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 5\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn qpdf_clips_target_painting_to_its_effective_print_box() {
    // Recorded QPDF 11.9.0 and 12.4.3 renders agree on these exact colors.
    for trimmed in [false, true] {
        for (command, layer, qpdf) in [
            (
                "qpdf input.pdf --overlay stamp.pdf -- result.pdf",
                "overlay",
                true,
            ),
            (
                "qpdf input.pdf --underlay stamp.pdf -- result.pdf",
                "underlay",
                true,
            ),
            (
                "pdftk input.pdf stamp stamp.pdf output result.pdf",
                "overlay",
                false,
            ),
            (
                "pdftk input.pdf background stamp.pdf output result.pdf",
                "underlay",
                false,
            ),
        ] {
            let fs = Arc::new(MemoryVfs::new());
            for (path, bytes) in [
                (b"/input.pdf".as_slice(), document(trimmed, false)),
                (b"/stamp.pdf".as_slice(), document(false, true)),
            ] {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    path,
                    &bytes,
                    &Default::default(),
                ))
                .unwrap();
            }
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            for command in [
                command,
                "pdftoppm -r 72 -png -singlefile result.pdf rendered",
                "convert rendered.png rendered.ppm",
            ] {
                let result = shell.exec(command).unwrap();
                assert_eq!(
                    (result.exit_code, result.stderr.as_str()),
                    (0, ""),
                    "{command}"
                );
            }
            let ppm = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/rendered.ppm",
                &Default::default(),
            ))
            .unwrap();
            let pixels = ppm.strip_prefix(b"P6\n120 100\n255\n").unwrap();
            for (x, y, expected) in [
                (
                    10,
                    50,
                    if trimmed && qpdf {
                        [255, 255, 255]
                    } else {
                        [255, 0, 0]
                    },
                ),
                (30, 50, [0, 255, 0]),
                (
                    60,
                    50,
                    if layer == "overlay" {
                        [0, 0, 255]
                    } else {
                        [0, 255, 0]
                    },
                ),
            ] {
                assert_eq!(
                    &pixels[(y * 120 + x) * 3..][..3],
                    expected,
                    "{layer}, trim={trimmed}, ({x}, {y})"
                );
            }
        }
    }
}
