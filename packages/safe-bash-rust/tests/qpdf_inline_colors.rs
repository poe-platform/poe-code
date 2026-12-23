use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, ExecutionBudget, MemoryVfs, Shell, ShellLimits, ShellOptions,
    commands::archive::try_run_archive_command,
};
use std::sync::Arc;

#[test]
fn named_indexed_inline_image_preserves_samples_and_reopened_pixels() {
    let fs = Arc::new(MemoryVfs::new());
    let input = include_bytes!("fixtures/qpdf-inline-indexed.pdf");
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        input,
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
    let result = shell.exec("qpdf in.pdf --externalize-inline-images --ii-min-bytes=0 --stream-data=uncompress out.pdf").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let output =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap();
    let text = String::from_utf8_lossy(&output);
    assert!(
        text.contains("/ColorSpace [ /Indexed /DeviceRGB 3"),
        "{text}"
    );
    assert!(
        output
            .windows(b"stream\n\0\x01\x02\x03\nendstream".len())
            .any(|w| w == b"stream\n\0\x01\x02\x03\nendstream")
    );
    assert!(text.contains("/ImExt1 Do\nQ"), "{text}");
    for command in [
        "qpdf out.pdf --check",
        "pdftoppm -r 72 -png -singlefile out.pdf rendered",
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
    let pixels = ppm.strip_prefix(b"P6\n240 160\n255\n").unwrap();
    // Recorded QPDF 12.4.3 output, independently checked with Poppler and PDFium.
    for (x, y, expected) in [
        (35, 95, [255, 0, 0]),
        (65, 95, [0, 255, 0]),
        (35, 125, [0, 0, 255]),
        (65, 125, [255, 255, 0]),
    ] {
        assert_eq!(&pixels[(y * 240 + x) * 3..][..3], expected);
    }
}

fn document(content: &[u8], color: &str) -> Vec<u8> {
    let form = b"q BI /W 1 /H 1 /BPC 8 /CS /Palette ID \xff\0\xff EI Q";
    let bodies = [
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources 5 0 R >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 160] /Contents 4 0 R >>".to_vec(),
        [format!("<< /Length {} >>\nstream\n", content.len()).as_bytes(), content, b"\nendstream"].concat(),
        b"<< /ColorSpace 6 0 R /XObject << /Fm 8 0 R >> >>".to_vec(),
        b"<< /Palette 7 0 R >>".to_vec(),
        color.as_bytes().to_vec(),
        [format!("<< /Subtype /Form /Type /XObject /BBox [0 0 1 1] /Resources << /ColorSpace << /Palette /DeviceRGB >> >> /Length {} >>\nstream\n", form.len()).as_bytes(), form, b"\nendstream"].concat(),
    ];
    let mut out = b"%PDF-1.4\n".to_vec();
    let mut offsets = vec![];
    for (i, body) in bodies.iter().enumerate() {
        offsets.push(out.len());
        out.extend_from_slice(format!("{} 0 obj\n", i + 1).as_bytes());
        out.extend_from_slice(body);
        out.extend_from_slice(b"\nendobj\n");
    }
    let start = out.len();
    out.extend_from_slice(b"xref\n0 9\n0000000000 65535 f \n");
    for offset in offsets {
        out.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    out.extend_from_slice(
        format!("trailer << /Size 9 /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n").as_bytes(),
    );
    out
}

#[test]
fn effective_page_colors_preserve_binary_boundaries_and_form_scope() {
    for (space, definition, filter, data, expected) in [
        (
            "/G",
            "/DeviceRGB",
            "",
            b"\0\x40\x80\xff".as_slice(),
            "/DeviceGray",
        ),
        (
            "/RGB",
            "/DeviceGray",
            "",
            b"\0\x40\x80\xff\0\x40\x80\xff\0\x40\x80\xff",
            "/DeviceRGB",
        ),
        (
            "/CMYK",
            "/DeviceGray",
            "",
            b"\0\x40\x80\xff\0\x40\x80\xff\0\x40\x80\xff\0\x40\x80\xff",
            "/DeviceCMYK",
        ),
        (
            "/Palette",
            "/DeviceGray",
            "",
            b"\0\x40\x80\xff",
            "/DeviceGray",
        ),
        ("/Palette", "/DeviceGray", "", b" EI ", "/DeviceGray"),
        (
            "/Palette",
            "[/Indexed /DeviceRGB 3 <ff000000ff000000ffffff00>]",
            "",
            b"\0\x01\x02\x03",
            "[ /Indexed /DeviceRGB 3",
        ),
        (
            "/Palette",
            "/DeviceGray",
            "/F /AHx",
            b"004080ff>",
            "/DeviceGray",
        ),
        (
            "/Palette",
            "/DeviceGray",
            "/F []",
            b"\0\x40\x80\xff",
            "/DeviceGray",
        ),
    ] {
        let content = [
            format!("q 60 0 0 60 20 20 cm BI /W 2 /H 2 /BPC 8 /CS {space} {filter} ID ").as_bytes(),
            data,
            b" EI Q q 20 0 0 20 100 20 cm /Fm Do Q",
        ]
        .concat();
        let input = document(&content, definition);
        let fs = Arc::new(MemoryVfs::new());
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
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell.exec("qpdf in.pdf --externalize-inline-images --ii-min-bytes=0 --stream-data=preserve --compress-streams=n out.pdf").unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{space} {definition} {filter}"
        );
        let output =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap();
        let text = String::from_utf8_lossy(&output);
        assert!(text.contains(&format!("/ColorSpace {expected}")), "{text}");
        let payload = [b"stream\n".as_slice(), data, b"\nendstream"].concat();
        assert!(output.windows(payload.len()).any(|w| w == payload));
        assert!(text.contains("/ImExt1 Do\nQ\n"), "{text}");
        // The Form's /Palette remains in the Form's own resource scope.
        for command in [
            "pdftoppm -r 72 -png -singlefile out.pdf rendered",
            "convert rendered.png rendered.ppm",
        ] {
            let result = shell.exec(command).unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        }
        let ppm = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/rendered.ppm",
            &Default::default(),
        ))
        .unwrap();
        let pixels = ppm.strip_prefix(b"P6\n240 160\n255\n").unwrap();
        assert_eq!(&pixels[(130 * 240 + 110) * 3..][..3], [255, 0, 255]);
    }
}

#[test]
fn named_inline_images_keep_limits_and_failures_atomic() {
    let fs = MemoryVfs::new();
    let input = include_bytes!("fixtures/qpdf-inline-indexed.pdf");
    for (path, bytes) in [
        (b"/in.pdf".as_slice(), input.as_slice()),
        (b"/out.pdf", b"KEEP"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    for (memory, output, cancelled, success) in [
        (64 * 1024 * 1024, 1024 * 1024, true, false),
        (64 * 1024 * 1024, 128, false, false),
        (1024, 1024 * 1024, false, false),
        (64 * 1024 * 1024, 1024 * 1024, false, true),
    ] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: memory,
                max_output_bytes: output,
                ..Default::default()
            },
            None,
        );
        if cancelled {
            budget.cancel_token.cancel();
        }
        let result = try_run_archive_command(
            "qpdf",
            &[
                "/in.pdf",
                "--externalize-inline-images",
                "--ii-min-bytes=0",
                "/out.pdf",
            ]
            .map(str::to_owned),
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        assert_eq!(result.exit_code == 0, success, "{}", result.stderr);
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
        if !success {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                    .unwrap(),
                b"KEEP"
            );
        }
    }
}

#[test]
fn unresolved_named_colors_are_not_guessed_as_rgb() {
    for definition in ["/Missing", "/Palette"] {
        let fs = MemoryVfs::new();
        let input = document(
            b"q BI /W 1 /H 1 /BPC 8 /CS /Palette ID abc EI Q",
            definition,
        );
        for (path, data) in [
            (b"/in.pdf".as_slice(), input.as_slice()),
            (b"/out.pdf", b"KEEP"),
        ] {
            run_fuse_future(write_fuse_file(&fs.fuse(), path, data, &Default::default())).unwrap();
        }
        let budget = ExecutionBudget::default();
        let result = try_run_archive_command(
            "qpdf",
            &[
                "/in.pdf",
                "--externalize-inline-images",
                "--ii-min-bytes=0",
                "/out.pdf",
            ]
            .map(str::to_owned),
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (2, "qpdf: invalid PDF content stream\n")
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
}
