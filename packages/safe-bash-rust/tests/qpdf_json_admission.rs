use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};

#[path = "fixtures/qpdf-json-admission.rs"]
mod fixture;

#[test]
fn json_import_and_update_preserve_limits_and_destinations() {
    let samples = vec![170; 48 * 1024];
    let update = fixture::update(&samples);
    // Import adds a catalog and page tree to the same inline stream shape.
    let import = update.replace(
        "\"obj:5 0 R\":",
        concat!(
            "\"obj:1 0 R\":{\"value\":{\"/Type\":\"/Catalog\",\"/Pages\":\"2 0 R\",\"/Payload\":\"5 0 R\"}},",
            "\"obj:2 0 R\":{\"value\":{\"/Type\":\"/Pages\",\"/Count\":1,\"/Kids\":[\"3 0 R\"]}},",
            "\"obj:3 0 R\":{\"value\":{\"/Type\":\"/Page\",\"/Parent\":\"2 0 R\",\"/MediaBox\":[0,0,320,240]}},",
            "\"obj:5 0 R\":"
        ),
    );
    for (json, args) in [
        (
            update.as_bytes(),
            vec!["/input.pdf", "--update-from-json=/input.json", "/out.pdf"],
        ),
        (
            import.as_bytes(),
            vec!["--json-input", "/input.json", "/out.pdf"],
        ),
    ] {
        for (memory, input, output, success) in [
            (4 << 20, 1 << 20, 1 << 20, true),
            (64 << 10, 1 << 20, 1 << 20, false),
            (4 << 20, 32 << 10, 1 << 20, false),
            (4 << 20, 1 << 20, 16 << 10, false),
        ] {
            let fs = MemoryVfs::new();
            let fuse = fs.fuse();
            let files = [
                (b"/input.pdf".as_slice(), fixture::INPUT),
                (b"/input.json", json),
                (b"/out.pdf", b"KEEP"),
                (b"/keep", b"UNCHANGED"),
            ];
            for (path, bytes) in files {
                run_fuse_future(write_fuse_file(&fuse, path, bytes, &Default::default())).unwrap();
            }
            let before = read_fuse_directory(&fuse, b"/", &Default::default()).unwrap();
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_memory_bytes: memory,
                    max_input_bytes: input,
                    max_output_bytes: output,
                    ..Default::default()
                },
                None,
            );
            let mut args = args.iter().map(|s| s.to_string()).collect::<Vec<_>>();
            args.push("--stream-data=preserve".into());
            let result = try_run_archive_command(
                "qpdf",
                &args,
                "",
                "/",
                &Default::default(),
                &fuse,
                &budget,
            )
            .unwrap();
            assert_eq!(
                result.exit_code,
                if success { 0 } else { 2 },
                "{args:?}: {}",
                result.stderr
            );
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            assert_eq!(
                read_fuse_directory(&fuse, b"/", &Default::default()).unwrap(),
                before
            );
            for (path, bytes) in files {
                if !success || path != b"/out.pdf" {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(&fuse, path, &Default::default())).unwrap(),
                        bytes
                    );
                }
            }
            if success {
                let result = try_run_archive_command(
                    "qpdf",
                    &["/out.pdf", "--show-object=5", "--raw-stream-data"].map(str::to_owned),
                    "",
                    "/",
                    &Default::default(),
                    &fuse,
                    &ExecutionBudget::default(),
                )
                .unwrap();
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                assert!(
                    safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout) == samples,
                    "{args:?}: stream samples changed"
                );
                let result = try_run_archive_command(
                    "qpdf",
                    &["/out.pdf", "--check"].map(str::to_owned),
                    "",
                    "/",
                    &Default::default(),
                    &fuse,
                    &ExecutionBudget::default(),
                )
                .unwrap();
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                if args[0] == "/input.pdf" {
                    for options in [
                        vec!["--show-object=3"],
                        vec!["--show-object=4", "--raw-stream-data"],
                        vec!["--show-object=7"],
                    ] {
                        let mut reports = Vec::new();
                        for path in ["/input.pdf", "/out.pdf"] {
                            let args = std::iter::once(path)
                                .chain(options.iter().copied())
                                .map(str::to_owned)
                                .collect::<Vec<_>>();
                            let result = try_run_archive_command(
                                "qpdf",
                                &args,
                                "",
                                "/",
                                &Default::default(),
                                &fuse,
                                &ExecutionBudget::default(),
                            )
                            .unwrap();
                            assert_eq!(result.exit_code, 0, "{}", result.stderr);
                            reports.push(result.stdout);
                        }
                        assert_eq!(reports[0], reports[1], "{options:?}");
                    }
                }
            } else {
                assert!(
                    result.stderr.contains("limit exceeded"),
                    "{}",
                    result.stderr
                );
            }
        }
    }
}

#[test]
fn large_inline_whole_command_still_reports_rewrite_refusal_atomically() {
    // apply has its own 128 MiB success test. This deliberately checks the
    // separate full-output path at the original caller-supplied allowance.
    let update = fixture::update(&fixture::samples());
    let fs = MemoryVfs::new();
    let fuse = fs.fuse();
    let files = [
        (b"/input.pdf".as_slice(), fixture::INPUT),
        (b"/input.json", update.as_bytes()),
        (b"/out.pdf", b"KEEP"),
        (b"/keep", b"UNCHANGED"),
    ];
    for (path, bytes) in files {
        run_fuse_future(write_fuse_file(&fuse, path, bytes, &Default::default())).unwrap();
    }
    let budget = ExecutionBudget::new(
        ShellLimits {
            max_memory_bytes: 128 << 20,
            max_input_bytes: 32 << 20,
            max_output_bytes: 16 << 20,
            ..Default::default()
        },
        None,
    );
    let result = try_run_archive_command(
        "qpdf",
        &["/input.pdf", "--update-from-json=/input.json", "/out.pdf"].map(str::to_owned),
        "",
        "/",
        &Default::default(),
        &fuse,
        &budget,
    )
    .unwrap();
    assert_eq!(result.exit_code, 2, "{}", result.stderr);
    assert!(
        result.stderr.contains("working-memory byte limit exceeded"),
        "{}",
        result.stderr
    );
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
    for (path, bytes) in files {
        assert_eq!(
            run_fuse_future(read_fuse_file(&fuse, path, &Default::default())).unwrap(),
            bytes
        );
    }
}
