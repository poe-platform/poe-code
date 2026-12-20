use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};

#[test]
fn jp2_exports_stored_bytes_with_bounded_atomic_staging() {
    for (pdf, expected) in [
        (
            include_bytes!("../../pdf-ast/src/fixtures/jpx-alpha/jpx-rgb.pdf").as_slice(),
            include_bytes!("fixtures/jpx-export/rgb8.jp2").as_slice(),
        ),
        (
            include_bytes!("../../pdf-ast/src/fixtures/jpx-alpha/jpx-gray16.pdf").as_slice(),
            include_bytes!("fixtures/jpx-export/gray16.jp2").as_slice(),
        ),
    ] {
        for flag in ["-jp2", "-all"] {
            for case in [
                "success", "page", "input", "output", "memory", "cancel", "deadline",
            ] {
                let fs = MemoryVfs::new();
                let fuse = fs.fuse();
                let output = if case == "page" {
                    "/image-001-000.jp2"
                } else {
                    "/image-000.jp2"
                };
                for (path, bytes) in [("/input.pdf", pdf), (output, b"KEEP"), ("/keep", b"KEEP")] {
                    run_fuse_future(write_fuse_file(
                        &fuse,
                        path.as_bytes(),
                        bytes,
                        &Default::default(),
                    ))
                    .unwrap();
                }
                let before: Vec<_> = read_fuse_directory(&fuse, b"/", &Default::default())
                    .unwrap()
                    .into_iter()
                    .map(|entry| entry.name)
                    .collect();
                let budget = ExecutionBudget::new(
                    ShellLimits {
                        // Too small for decoded pixels: raw export must never need them.
                        max_input_bytes: pdf.len() - usize::from(case == "input"),
                        max_output_bytes: if case == "output" {
                            expected.len() - 1
                        } else {
                            expected.len() + output.len() + 1
                        },
                        max_memory_bytes: if case == "memory" {
                            16 * 1024
                        } else {
                            64 * 1024 * 1024
                        },
                        ..Default::default()
                    },
                    (case == "deadline").then_some(0),
                );
                if case == "cancel" {
                    budget.cancel_token.cancel();
                }
                let mut args = vec![flag, "-print-filenames"];
                if case == "page" {
                    args.push("-p");
                }
                args.extend(["/input.pdf", "/image"]);
                let result = try_run_archive_command(
                    "pdfimages",
                    &args.into_iter().map(str::to_owned).collect::<Vec<_>>(),
                    "",
                    "/",
                    &Default::default(),
                    &fuse,
                    &budget,
                )
                .unwrap();
                let bytes = run_fuse_future(read_fuse_file(
                    &fuse,
                    output.as_bytes(),
                    &Default::default(),
                ))
                .unwrap();
                if matches!(case, "success" | "page") {
                    assert_eq!(result.exit_code, 0, "{flag} {case}: {}", result.stderr);
                    assert!(result.stderr.is_empty(), "{}", result.stderr);
                    assert_eq!(result.stdout, format!("{output}\n"));
                    assert_eq!(bytes, expected);
                } else {
                    assert_ne!(result.exit_code, 0, "{flag} {case}");
                    assert!(!result.stderr.is_empty());
                    assert!(result.stdout.is_empty());
                    assert_eq!(bytes, b"KEEP");
                }
                for (path, bytes) in [("/input.pdf", pdf), ("/keep", b"KEEP")] {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            &fuse,
                            path.as_bytes(),
                            &Default::default()
                        ))
                        .unwrap(),
                        bytes
                    );
                }
                assert_eq!(budget.alloc_guard.current_bytes(), 0);
                let after: Vec<_> = read_fuse_directory(&fuse, b"/", &Default::default())
                    .unwrap()
                    .into_iter()
                    .map(|entry| entry.name)
                    .collect();
                assert_eq!(
                    before, after,
                    "no scratch or alternate-format output survives"
                );
            }
        }
    }
}
