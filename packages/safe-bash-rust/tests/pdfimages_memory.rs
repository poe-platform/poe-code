use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};

fn image_pdf(jpeg: bool) -> Vec<u8> {
    let (width, height, filter, samples) = if jpeg {
        (
            17,
            13,
            "/Filter /DCTDecode",
            include_bytes!("../../pdf-ast/src/fixtures/jpeg-RGB-0-0-17.jpg").to_vec(),
        )
    } else {
        (256, 256, "", (0..196608).map(|i| (i % 251) as u8).collect())
    };
    let mut image = format!("<< /Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace /DeviceRGB /BitsPerComponent 8 {filter} /Length {} >>\nstream\n", samples.len()).into_bytes();
    image.extend(samples);
    image.extend_from_slice(b"\nendstream");
    let objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 256 256] /Resources << /XObject << /Im 4 0 R >> >> /Contents 5 0 R >>".to_vec(),
        image,
        b"<< /Length 25 >>\nstream\n256 0 0 256 0 0 cm /Im Do\n\nendstream".to_vec(),
    ];
    let mut pdf = b"%PDF-1.4\n".to_vec();
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend_from_slice(format!("{} 0 obj\n", i + 1).as_bytes());
        pdf.extend_from_slice(object);
        pdf.extend_from_slice(b"\nendobj\n");
    }
    let xref = pdf.len();
    pdf.extend_from_slice(b"xref\n0 6\n0000000000 65535 f \n");
    for offset in offsets {
        pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!("trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n").as_bytes(),
    );
    pdf
}

#[test]
fn pdfimages_honors_working_memory_and_preserves_destinations() {
    for (flag, ext) in [
        ("-list", "png"),
        ("-png", "png"),
        ("-tiff", "tif"),
        ("-p", "ppm"),
        ("-j", "jpg"),
        ("-all", "jpg"),
    ] {
        let mut expected = None;
        for maximum in [0, 1, 16384, 16 * 1024 * 1024, 32 * 1024 * 1024] {
            let fs = MemoryVfs::new();
            let fuse = fs.fuse();
            let path = if flag == "-p" {
                format!("/img-001-000.{ext}")
            } else {
                format!("/img-000.{ext}")
            };
            run_fuse_future(write_fuse_file(
                &fuse,
                b"/input.pdf",
                &image_pdf(ext == "jpg"),
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                &fuse,
                path.as_bytes(),
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_memory_bytes: maximum,
                    ..Default::default()
                },
                None,
            );
            let mut args = vec![flag.to_owned(), "/input.pdf".to_owned()];
            if flag != "-list" {
                args.push("/img".to_owned());
            }
            let result = try_run_archive_command(
                "pdfimages",
                &args,
                "",
                "/",
                &Default::default(),
                &fuse,
                &budget,
            )
            .unwrap();
            let bytes =
                run_fuse_future(read_fuse_file(&fuse, path.as_bytes(), &Default::default()))
                    .unwrap();
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            if maximum <= 16384 {
                assert_ne!(result.exit_code, 0, "{flag} {maximum}");
                assert!(
                    result.stderr.contains("working-memory byte limit"),
                    "{}",
                    result.stderr
                );
                assert_eq!(bytes, b"KEEP");
                assert!(result.stdout.is_empty());
            } else {
                assert_eq!(result.exit_code, 0, "{flag} {maximum}: {}", result.stderr);
                if flag == "-list" {
                    assert_eq!(result.stdout.lines().count(), 3);
                } else {
                    assert_ne!(bytes, b"KEEP");
                }
                if ext == "jpg" {
                    assert_eq!(
                        bytes,
                        include_bytes!("../../pdf-ast/src/fixtures/jpeg-RGB-0-0-17.jpg")
                    );
                }
                if ext == "ppm" {
                    let mut expected = b"P6\n256 256\n255\n".to_vec();
                    expected.extend((0..196608).map(|i| (i % 251) as u8));
                    assert_eq!(bytes, expected);
                }
                let output = (result.stdout, bytes);
                assert_eq!(&output, expected.get_or_insert_with(|| output.clone()));
            }
        }
    }
}

#[test]
fn pdfimages_shares_nested_allowance_and_releases_after_failure_success_and_cancellation() {
    let fs = MemoryVfs::new();
    let fuse = fs.fuse();
    run_fuse_future(write_fuse_file(
        &fuse,
        b"/input.pdf",
        &image_pdf(false),
        &Default::default(),
    ))
    .unwrap();
    let parent = ExecutionBudget::new(
        ShellLimits {
            max_memory_bytes: 16 * 1024 * 1024,
            ..Default::default()
        },
        None,
    );
    let mut child = ExecutionBudget::default();
    child.alloc_guard = parent.alloc_guard.clone();
    let held = parent.alloc_guard.scope();
    let reserved = parent.limits.max_memory_bytes - 16384;
    held.reserve(reserved).unwrap();
    let args = ["-png", "/input.pdf", "/img"].map(str::to_owned);
    let run = || {
        try_run_archive_command(
            "pdfimages",
            &args,
            "",
            "/",
            &Default::default(),
            &fuse,
            &child,
        )
        .unwrap()
    };
    for _ in 0..2 {
        run_fuse_future(write_fuse_file(
            &fuse,
            b"/img-000.png",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let result = run();
        assert_ne!(result.exit_code, 0);
        assert!(
            result.stderr.contains("working-memory byte limit"),
            "{}",
            result.stderr
        );
        assert_eq!(parent.alloc_guard.current_bytes(), reserved);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fuse, b"/img-000.png", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
    drop(held);
    for _ in 0..2 {
        let result = run();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(parent.alloc_guard.current_bytes(), 0);
    }
    run_fuse_future(write_fuse_file(
        &fuse,
        b"/img-000.png",
        b"KEEP",
        &Default::default(),
    ))
    .unwrap();
    child.cancel_token.cancel();
    assert_ne!(run().exit_code, 0);
    assert_eq!(parent.alloc_guard.current_bytes(), 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fuse, b"/img-000.png", &Default::default())).unwrap(),
        b"KEEP"
    );
}

#[test]
fn pdfimages_keeps_input_output_and_stdin_limits_independent() {
    for stdin in [false, true] {
        for failure in ["input", "output", "memory", "cancel"] {
            let fs = MemoryVfs::new();
            let fuse = fs.fuse();
            let pdf = image_pdf(false);
            run_fuse_future(write_fuse_file(
                &fuse,
                b"/input.pdf",
                &pdf,
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                &fuse,
                b"/img-000.png",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_input_bytes: if failure == "input" { 0 } else { 1 << 30 },
                    max_output_bytes: if failure == "output" { 0 } else { 1 << 30 },
                    max_memory_bytes: if failure == "memory" { 16384 } else { 16 << 20 },
                    ..Default::default()
                },
                None,
            );
            if failure == "cancel" {
                budget.cancel_token.cancel();
            }
            let args = ["-png", if stdin { "-" } else { "/input.pdf" }, "/img"].map(str::to_owned);
            let input = safe_bash_rust::vfs::bytes_to_stream_string(&pdf);
            let result = try_run_archive_command(
                "pdfimages",
                &args,
                if stdin { &input } else { "" },
                "/",
                &Default::default(),
                &fuse,
                &budget,
            )
            .unwrap();
            assert_ne!(result.exit_code, 0, "{stdin} {failure}");
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, b"/img-000.png", &Default::default()))
                    .unwrap(),
                b"KEEP"
            );
        }
    }
}

#[test]
fn extraction_admits_pixel_and_encoding_storage_after_the_parser_fits() {
    let fs = MemoryVfs::new();
    let fuse = fs.fuse();
    run_fuse_future(write_fuse_file(
        &fuse,
        b"/input.pdf",
        &image_pdf(false),
        &Default::default(),
    ))
    .unwrap();
    let budget = ExecutionBudget::new(
        ShellLimits {
            max_memory_bytes: 4 << 20,
            ..Default::default()
        },
        None,
    );
    let listed = try_run_archive_command(
        "pdfimages",
        &["-list", "/input.pdf"].map(str::to_owned),
        "",
        "/",
        &Default::default(),
        &fuse,
        &budget,
    )
    .unwrap();
    assert_eq!(listed.exit_code, 0, "{}", listed.stderr);
    run_fuse_future(write_fuse_file(
        &fuse,
        b"/img-000.png",
        b"KEEP",
        &Default::default(),
    ))
    .unwrap();
    let extracted = try_run_archive_command(
        "pdfimages",
        &["-png", "/input.pdf", "/img"].map(str::to_owned),
        "",
        "/",
        &Default::default(),
        &fuse,
        &budget,
    )
    .unwrap();
    assert_ne!(extracted.exit_code, 0);
    assert!(
        extracted.stderr.contains("working-memory byte limit"),
        "{}",
        extracted.stderr
    );
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fuse, b"/img-000.png", &Default::default())).unwrap(),
        b"KEEP"
    );
}

#[test]
fn plugin_invocation_uses_the_callers_pdf_memory_limit() {
    use safe_bash_rust::{CommandResult, Shell};
    use std::sync::Arc;
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        &image_pdf(false),
        &Default::default(),
    ))
    .unwrap();
    shell.register_command(
        "extract",
        Arc::new(|ctx| {
            let result = ctx.invoke(
                "pdfimages",
                &["-png", "/input.pdf", "/img"].map(str::to_owned),
                Default::default(),
                &mut String::new(),
            )?;
            Ok(CommandResult {
                stdout: result.stdout,
                stderr: result.stderr,
                exit_code: result.exit_code,
                env: ctx.env.clone(),
                cwd: ctx.cwd.clone(),
            })
        }),
    );
    for maximum in [16384, 16 << 20] {
        shell.set_limits(ShellLimits {
            max_memory_bytes: maximum,
            ..Default::default()
        });
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/img-000.png",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("extract").unwrap();
        assert_eq!(result.exit_code == 0, maximum > 16384, "{}", result.stderr);
        let bytes = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/img-000.png",
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(bytes == b"KEEP", maximum == 16384);
    }
}
