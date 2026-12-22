use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, Shell, ShellLimits, commands::archive::try_run_archive_command,
};

const TEXT: &[u8] = include_bytes!("fixtures/flate-recovery/text-flate-good.pdf");
const RECOVERED_TEXT: &[u8] = include_bytes!("fixtures/flate-recovery/text-flate-no-checksum.pdf");
const HALF: &[u8] = include_bytes!("fixtures/flate-recovery/text-flate-half.pdf");
const IMAGE: &[u8] = include_bytes!("fixtures/flate-recovery/image-good.pdf");
const RECOVERED_IMAGE: &[u8] =
    include_bytes!("fixtures/flate-recovery/image-flate-no-checksum.pdf");
const WARNING: &str =
    "Syntax Warning: Recovered complete Flate stream with missing zlib checksum\n";

#[test]
fn public_read_commands_recover_exact_text_and_pixels() {
    for (control, recovered) in [(TEXT, RECOVERED_TEXT), (IMAGE, RECOVERED_IMAGE)] {
        for (command, output, warns) in [
            (
                "pdftotext -nopgbrk /in.pdf /out.txt",
                "/out.txt",
                control == TEXT,
            ),
            (
                "pdftoppm -png -r 72 -singlefile /in.pdf /out",
                "/out.png",
                true,
            ),
            (
                "pdftocairo -png -r 72 -singlefile /in.pdf /out",
                "/out.png",
                true,
            ),
            (
                "pdfimages -png /in.pdf /out",
                if control == IMAGE { "/out-000.png" } else { "" },
                true,
            ),
        ] {
            let mut expected = Vec::new();
            for (bytes, damaged) in [(control, false), (recovered, true)] {
                let (mut shell, _) = Shell::with_memory_fs();
                run_fuse_future(write_fuse_file(
                    shell.fs().as_ref(),
                    b"/in.pdf",
                    bytes,
                    &Default::default(),
                ))
                .unwrap();
                let result = shell.exec(command).unwrap();
                assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
                assert!(!result.used_typescript_bridge);
                assert_eq!(
                    result.stderr,
                    if damaged && warns { WARNING } else { "" },
                    "{command}"
                );
                if !output.is_empty() {
                    let data = run_fuse_future(read_fuse_file(
                        shell.fs().as_ref(),
                        output.as_bytes(),
                        &Default::default(),
                    ))
                    .unwrap();
                    if damaged {
                        assert_eq!(data, expected, "{command}");
                    } else {
                        expected = data;
                    }
                    if output.ends_with(".txt") {
                        assert_eq!(expected, b"ALPHA REPORT\n\n");
                    }
                }
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        shell.fs().as_ref(),
                        b"/in.pdf",
                        &Default::default()
                    ))
                    .unwrap(),
                    bytes
                );
                let quiet = command.replacen(' ', " -q ", 1);
                let quiet = shell.exec(&quiet).unwrap();
                assert_eq!(quiet.exit_code, 0);
                assert!(quiet.stderr.is_empty());
            }
        }
        let (mut shell, _) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            shell.fs().as_ref(),
            b"/in.pdf",
            recovered,
            &Default::default(),
        ))
        .unwrap();
        let info = shell.exec("pdfinfo /in.pdf").unwrap();
        assert_eq!(info.exit_code, 0, "{}", info.stderr);
        assert!(info.stdout.contains("Pages:           1"));
        // Metadata inspection does not decode page content streams.
        assert!(info.stderr.is_empty());
        if control == IMAGE {
            assert_eq!(shell.exec("pdfimages /in.pdf /raw").unwrap().exit_code, 0);
            let pixels = run_fuse_future(read_fuse_file(
                shell.fs().as_ref(),
                b"/raw-000.ppm",
                &Default::default(),
            ))
            .unwrap();
            assert_eq!(
                pixels,
                [
                    b"P6\n2 2\n255\n".as_slice(),
                    &[255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0]
                ]
                .concat()
            );
        }
    }
}

#[test]
fn strict_rewrite_and_invalid_payloads_still_fail() {
    let (mut shell, _) = Shell::with_memory_fs();
    for bytes in [RECOVERED_TEXT, RECOVERED_IMAGE] {
        run_fuse_future(write_fuse_file(
            shell.fs().as_ref(),
            b"/in.pdf",
            bytes,
            &Default::default(),
        ))
        .unwrap();
        let checked = shell.exec("qpdf --check /in.pdf").unwrap();
        // Existing --check inspects stream structure, without inflating payloads.
        assert_eq!(checked.exit_code, 0);
        assert!(!checked.stderr.contains("Recovered complete Flate"));
        run_fuse_future(write_fuse_file(
            shell.fs().as_ref(),
            b"/out.pdf",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        assert_ne!(
            shell
                .exec("qpdf /in.pdf --stream-data=uncompress /out.pdf")
                .unwrap()
                .exit_code,
            0
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                shell.fs().as_ref(),
                b"/out.pdf",
                &Default::default()
            ))
            .unwrap(),
            b"KEEP"
        );
    }
    let mut bad_checksum = TEXT.to_vec();
    let end = bad_checksum
        .windows(10)
        .position(|v| v == b"\nendstream")
        .unwrap();
    bad_checksum[end - 1] ^= 1;
    let mut malformed = TEXT.to_vec();
    let start = malformed.windows(7).position(|v| v == b"stream\n").unwrap() + 7;
    malformed[start + 2] = 0x07; // Reserved DEFLATE block type.
    for bytes in [HALF, bad_checksum.as_slice(), malformed.as_slice()] {
        for (command, output) in [
            ("pdftotext -nopgbrk /in.pdf /out.txt", "/out.txt"),
            ("pdftoppm -png -r 72 -singlefile /in.pdf /out", "/out.png"),
            ("pdfimages -png /in.pdf /out", "/out-000.png"),
        ] {
            run_fuse_future(write_fuse_file(
                shell.fs().as_ref(),
                b"/in.pdf",
                bytes,
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                shell.fs().as_ref(),
                output.as_bytes(),
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let result = shell.exec(command).unwrap();
            assert_ne!(result.exit_code, 0, "{command}");
            assert!(!result.stderr.is_empty());
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    shell.fs().as_ref(),
                    output.as_bytes(),
                    &Default::default()
                ))
                .unwrap(),
                b"KEEP"
            );
        }
    }
}

#[test]
fn caller_limits_preserve_outputs_and_release_allocations() {
    for bytes in [RECOVERED_TEXT, RECOVERED_IMAGE] {
        for (command, args, output) in [
            (
                "pdftotext",
                vec!["-nopgbrk", "/in.pdf", "/out.txt"],
                "/out.txt",
            ),
            (
                "pdftoppm",
                vec!["-png", "-r", "72", "-singlefile", "/in.pdf", "/out"],
                "/out.png",
            ),
            ("pdfimages", vec!["-png", "/in.pdf", "/out"], "/out-000.png"),
        ] {
            for (limits, cancelled) in [
                (
                    ShellLimits {
                        max_memory_bytes: if command == "pdftotext" && bytes == RECOVERED_IMAGE {
                            0
                        } else {
                            2048
                        },
                        ..Default::default()
                    },
                    false,
                ),
                (
                    ShellLimits {
                        max_output_bytes: 1,
                        ..Default::default()
                    },
                    false,
                ),
                (
                    ShellLimits {
                        max_input_bytes: bytes.len() - 1,
                        ..Default::default()
                    },
                    false,
                ),
                (
                    ShellLimits {
                        max_pdf_parser_tokens: 1,
                        ..Default::default()
                    },
                    false,
                ),
                (ShellLimits::default(), true),
            ] {
                let fs = MemoryVfs::new();
                let fuse = fs.fuse();
                for (path, data) in [(b"/in.pdf".as_slice(), bytes), (output.as_bytes(), b"KEEP")] {
                    run_fuse_future(write_fuse_file(&fuse, path, data, &Default::default()))
                        .unwrap();
                }
                let budget = ExecutionBudget::new(limits, None);
                if cancelled {
                    budget.cancel_token.cancel();
                }
                let result = try_run_archive_command(
                    command,
                    &args.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
                    "",
                    "/",
                    &Default::default(),
                    &fuse,
                    &budget,
                )
                .unwrap();
                assert_ne!(
                    result.exit_code, 0,
                    "{command}/{:?}: {}",
                    budget.limits, result.stderr
                );
                assert_eq!(budget.alloc_guard.current_bytes(), 0, "{command}");
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fuse,
                        output.as_bytes(),
                        &Default::default()
                    ))
                    .unwrap(),
                    b"KEEP"
                );
            }
        }
    }
}

#[test]
fn diagnostic_and_file_bytes_share_the_output_budget_exactly_once() {
    for (bytes, command, output) in [
        (
            RECOVERED_TEXT,
            "pdftotext -nopgbrk /in.pdf /out.txt",
            "/out.txt",
        ),
        (
            RECOVERED_IMAGE,
            "pdfimages -png /in.pdf /out",
            "/out-000.png",
        ),
        (
            RECOVERED_IMAGE,
            "pdftoppm -png -r 72 -singlefile /in.pdf /out",
            "/out.png",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            shell.fs().as_ref(),
            b"/in.pdf",
            bytes,
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(shell.exec(command).unwrap().exit_code, 0);
        let expected = run_fuse_future(read_fuse_file(
            shell.fs().as_ref(),
            output.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        for quiet in [false, true] {
            for fits in [false, true] {
                let maximum =
                    expected.len() + if quiet { 0 } else { WARNING.len() } - usize::from(!fits);
                let (mut shell, _) = Shell::with_memory_fs();
                shell.set_limits(ShellLimits {
                    max_output_bytes: maximum,
                    ..Default::default()
                });
                run_fuse_future(write_fuse_file(
                    shell.fs().as_ref(),
                    b"/in.pdf",
                    bytes,
                    &Default::default(),
                ))
                .unwrap();
                run_fuse_future(write_fuse_file(
                    shell.fs().as_ref(),
                    output.as_bytes(),
                    b"KEEP",
                    &Default::default(),
                ))
                .unwrap();
                let command = if quiet {
                    command.replacen(' ', " -q ", 1)
                } else {
                    command.into()
                };
                let result = shell.exec(&command);
                assert_eq!(
                    result.as_ref().is_ok_and(|result| result.exit_code == 0),
                    fits,
                    "{command}/{maximum}: {:?}",
                    result.as_ref().map(|result| result.stderr.as_str())
                );
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        shell.fs().as_ref(),
                        output.as_bytes(),
                        &Default::default()
                    ))
                    .unwrap(),
                    if fits { expected.as_slice() } else { b"KEEP" }
                );
            }
        }
    }
}
