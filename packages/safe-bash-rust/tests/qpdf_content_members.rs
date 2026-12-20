use mcp_protocol_rust::json;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};

#[test]
fn check_rejects_non_stream_content_members_without_changing_files() {
    let fixtures = json::parse(
        include_bytes!("../../safe-bash-command-qpdf/src/fixtures/content-members.json"),
        Default::default(),
    )
    .unwrap();
    for name in [
        "null",
        "intact",
        "single",
        "absent",
        "dictionary",
        "indirect-null",
        "indirect-array",
    ] {
        let json::Value::String(units) = fixtures.get(name).unwrap() else {
            panic!("expected PDF string")
        };
        let input: Vec<u8> = units
            .iter()
            .map(|unit| u8::try_from(*unit).unwrap())
            .collect();
        let fs = MemoryVfs::new();
        let fuse = fs.fuse();
        for (path, bytes) in [
            (b"/in.pdf".as_slice(), input.as_slice()),
            (b"/out.pdf", b"KEEP"),
            (b"/KEEP", b"KEEP"),
        ] {
            run_fuse_future(write_fuse_file(&fuse, path, bytes, &Default::default())).unwrap();
        }
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: 64 << 20,
                ..Default::default()
            },
            None,
        );
        let args = [
            "--check",
            "--warning-exit-0",
            "--no-warn",
            "in.pdf",
            "out.pdf",
        ]
        .map(str::to_owned);
        let result =
            try_run_archive_command("qpdf", &args, "", "/", &Default::default(), &fuse, &budget)
                .unwrap();
        let valid = matches!(name, "intact" | "single" | "absent");
        assert_eq!(
            result.exit_code,
            if valid { 0 } else { 2 },
            "{name}: {result:?}"
        );
        // Recorded QPDF 11.9.0 diagnostic for null.pdf.
        assert_eq!(
            result.stderr,
            if valid {
                ""
            } else {
                "ERROR: page 1: page object 3 0: item index 1 (from 0): ignoring non-stream in an array of streams\nqpdf: errors detected\n"
            },
            "{name}"
        );
        assert_eq!(
            result
                .stdout
                .contains("No syntax or stream encoding errors found"),
            valid
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        for (path, bytes) in [
            (b"/in.pdf".as_slice(), input.as_slice()),
            (b"/out.pdf", b"KEEP"),
            (b"/KEEP", b"KEEP"),
        ] {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, path, &Default::default())).unwrap(),
                bytes
            );
        }
        if name == "null" {
            let args = ["in.pdf", "out.pdf", "--stream-data=preserve"].map(str::to_owned);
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
            assert_eq!(result.exit_code, 0, "{result:?}");
            let args = ["--check", "out.pdf"].map(str::to_owned);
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
            assert_eq!(result.exit_code, 2, "{result:?}");
            assert!(result.stderr.contains("item index 1 (from 0)"));
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}
