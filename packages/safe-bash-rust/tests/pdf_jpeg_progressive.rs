use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, commands::archive::try_run_archive_command};

#[test]
fn progressive_jpeg_scans_preserve_pixels_density_and_baseline() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        include_bytes!("../../safe-bash-command-pdftoppm/src/fixtures/jpeg-progressive.pdf"),
        &Default::default(),
    ))
    .unwrap();
    for (command, mode, components) in [
        ("pdftoppm", "-jpeg", 3),
        ("pdftoppm", "-jpegcmyk", 4),
        ("pdftocairo", "-jpeg", 3),
        ("pdftocairo", "-gray", 1),
    ] {
        let render = |options: &str| {
            let args = [
                "-jpeg",
                mode,
                "-singlefile",
                "-rx",
                "72",
                "-ry",
                "96",
                "-jpegopt",
                options,
                "/in.pdf",
                "/out",
            ]
            .map(str::to_owned);
            let budget = ExecutionBudget::new(Default::default(), None);
            let result = try_run_archive_command(
                command,
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &budget,
            )
            .unwrap();
            assert_eq!(result.exit_code, 0, "{command} {mode}: {}", result.stderr);
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.jpg", &Default::default())).unwrap()
        };
        let baseline = render("quality=90,progressive=n,optimize=n");
        assert_eq!(render("quality=90"), baseline);
        let expected = terminal_png_rust::jpeg::decode(&baseline, 1_000_000).unwrap();
        assert_eq!((expected.width, expected.height), (32, 32));
        for optimize in ["n", "y"] {
            let progressive = render(&format!("quality=90,progressive=y,optimize={optimize}"));
            assert!(
                progressive.windows(2).any(|v| v == [255, 0xc2]),
                "{command} {mode} lacks SOF2"
            );
            assert!(!progressive.windows(2).any(|v| v == [255, 0xc0]));
            assert_eq!(
                progressive.windows(2).filter(|v| *v == [255, 0xda]).count(),
                components + 1
            );
            assert_eq!(&progressive[14..18], &[0, 72, 0, 96]);
            let actual = terminal_png_rust::jpeg::decode(&progressive, 1_000_000).unwrap();
            assert_eq!(
                (actual.width, actual.height),
                (expected.width, expected.height)
            );
            assert_eq!(actual.pixels, expected.pixels);
        }
        assert_eq!(render("quality=90,progressive=y,progressive=n"), baseline);
    }
}

#[test]
fn progressive_limits_and_cancellation_preserve_destination() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        include_bytes!("../../safe-bash-command-pdftoppm/src/fixtures/jpeg-progressive.pdf"),
        &Default::default(),
    ))
    .unwrap();
    for command in ["pdftoppm", "pdftocairo"] {
        for (output, memory, cancelled) in [
            (500, usize::MAX, false),
            (usize::MAX, 8, false),
            (usize::MAX, usize::MAX, true),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/out.jpg",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let budget = ExecutionBudget::new(
                safe_bash_rust::ShellLimits {
                    max_output_bytes: output,
                    max_memory_bytes: memory,
                    ..Default::default()
                },
                None,
            );
            if cancelled {
                budget.cancel_token.cancel();
            }
            let args = [
                "-jpeg",
                "-singlefile",
                "-r",
                "72",
                "-jpegopt",
                "quality=90,progressive=y",
                "/in.pdf",
                "/out",
            ]
            .map(str::to_owned);
            let result = try_run_archive_command(
                command,
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &budget,
            )
            .unwrap();
            assert_ne!(result.exit_code, 0);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.jpg", &Default::default()))
                    .unwrap(),
                b"KEEP"
            );
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}
