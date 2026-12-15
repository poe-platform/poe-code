use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, commands::archive::try_run_archive_command};

const INPUT: &[u8] =
    include_bytes!("../../safe-bash-command-pdftoppm/src/fixtures/cairo-levels.pdf");
const FORMATS: [&str; 7] = ["-png", "-jpeg", "-tiff", "-ps", "-eps", "-pdf", "-svg"];

#[test]
fn cairo_requires_one_distinct_format_before_publication() {
    let mut invalid = vec![vec![], vec!["-png", "-jpeg", "-png"]];
    for first in FORMATS {
        for second in FORMATS {
            if first != second {
                invalid.push(vec![first, second]);
            }
        }
    }
    let mut destinations = vec!["/out".to_owned()];
    for ext in ["png", "jpg", "tif", "ps", "eps", "pdf", "svg", "ppm"] {
        destinations.extend([format!("/out.{ext}"), format!("/out-1.{ext}")]);
    }
    for flags in invalid {
        for output in ["/out", "-"] {
            let fs = MemoryVfs::new();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/in.pdf",
                INPUT,
                &Default::default(),
            ))
            .unwrap();
            for path in &destinations {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    path.as_bytes(),
                    b"KEEP",
                    &Default::default(),
                ))
                .unwrap();
            }
            let args = ["-r", "72"]
                .into_iter()
                .chain(flags.iter().copied())
                .chain(["/in.pdf", output])
                .map(str::to_owned)
                .collect::<Vec<_>>();
            let budget = ExecutionBudget::default();
            let result = try_run_archive_command(
                "pdftocairo",
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &budget,
            )
            .unwrap();
            assert_eq!(result.exit_code, 99, "{args:?}");
            // Recorded Poppler 24.02.0 diagnostics, including its historical format lists.
            assert_eq!(
                result.stderr,
                if flags.is_empty() {
                    "Error: one of the output format options (-png, -jpeg, -ps, -eps, -pdf, -print, -printdlg, -svg) must be used.\n"
                } else {
                    "Error: use only one of the output format options (-png, -jpeg, -ps, -eps, -pdf, -printdlg, -print, -svg).\n"
                }
            );
            assert_eq!(result.stdout, "");
            for path in &destinations {
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        path.as_bytes(),
                        &Default::default()
                    ))
                    .unwrap(),
                    b"KEEP"
                );
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                INPUT
            );
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}

#[test]
fn cairo_accepts_single_and_repeated_formats_and_ppm_keeps_defaults() {
    for (cmd, flags, output) in FORMATS
        .into_iter()
        .flat_map(|format| {
            let ext = match format {
                "-jpeg" => "jpg",
                "-tiff" => "tif",
                _ => &format[1..],
            };
            let output = if matches!(format, "-png" | "-jpeg" | "-tiff") {
                format!("/out-1.{ext}")
            } else {
                format!("/out.{ext}")
            };
            [
                ("pdftocairo", vec![format], output.clone()),
                ("pdftocairo", vec![format, format], output),
            ]
        })
        .chain([
            ("pdftocairo", vec!["-jpeg", "-jpg"], "/out-1.jpg".to_owned()),
            ("pdftoppm", vec![], "/out-1.ppm".to_owned()),
            ("pdftoppm", vec!["-jpeg", "-png"], "/out-1.png".to_owned()),
        ])
    {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            INPUT,
            &Default::default(),
        ))
        .unwrap();
        let args = ["-r", "72"]
            .into_iter()
            .chain(flags)
            .chain(["/in.pdf", "/out"])
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let budget = ExecutionBudget::default();
        let result = try_run_archive_command(
            cmd,
            &args,
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
        assert_eq!(result.stdout, "");
        assert!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                output.as_bytes(),
                &Default::default()
            ))
            .unwrap()
            .len()
                > 4,
            "{args:?}"
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
