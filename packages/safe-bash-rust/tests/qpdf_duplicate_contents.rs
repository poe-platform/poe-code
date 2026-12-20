use mcp_protocol_rust::json;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};

#[test]
fn repeated_contents_rewrites_keep_last_value_and_check_cleanly() {
    let fixtures = json::parse(
        include_bytes!("../../pdf-ast/src/fixtures/duplicate-contents.json"),
        Default::default(),
    )
    .unwrap();
    for name in ["clean", "old-new", "new-old"] {
        let json::Value::String(units) = fixtures.get(name).unwrap() else {
            panic!("PDF fixture must be a string")
        };
        let input: Vec<u8> = units
            .iter()
            .map(|unit| u8::try_from(*unit).unwrap())
            .collect();
        let fs = MemoryVfs::new();
        let fuse = fs.fuse();
        for (path, bytes) in [
            (b"/in.pdf".as_slice(), input.as_slice()),
            (b"/KEEP", b"KEEP"),
        ] {
            run_fuse_future(write_fuse_file(&fuse, path, bytes, &Default::default())).unwrap();
        }
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_input_bytes: 8 << 20,
                max_output_bytes: 8 << 20,
                max_memory_bytes: 64 << 20,
                ..Default::default()
            },
            None,
        );
        let args = ["in.pdf", "out.pdf", "--stream-data=preserve"].map(str::to_owned);
        let result =
            try_run_archive_command("qpdf", &args, "", "/", &Default::default(), &fuse, &budget)
                .unwrap();
        let output =
            run_fuse_future(read_fuse_file(&fuse, b"/out.pdf", &Default::default())).unwrap();
        let text = String::from_utf8(output).unwrap();
        assert_eq!(text.matches("/Contents").count(), 1, "{name}: {text}");
        assert_eq!(
            result.exit_code,
            if name == "clean" { 0 } else { 3 },
            "{name}: {result:?}"
        );
        assert_eq!(
            result.stderr.contains(
                "dictionary has duplicated key /Contents; last occurrence overrides earlier ones"
            ),
            name != "clean"
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        for (path, bytes) in [
            (b"/in.pdf".as_slice(), input.as_slice()),
            (b"/KEEP", b"KEEP"),
        ] {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, path, &Default::default())).unwrap(),
                bytes
            );
        }
        for args in [
            vec!["out.pdf", "--check"],
            vec!["out.pdf", "--show-object=3"],
            vec![
                "out.pdf",
                if name == "new-old" {
                    "--show-object=4"
                } else {
                    "--show-object=5"
                },
                "--raw-stream-data",
            ],
        ] {
            let result = try_run_archive_command(
                "qpdf",
                &args.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
                "",
                "/",
                &Default::default(),
                &fuse,
                &budget,
            )
            .unwrap();
            assert_eq!(result.exit_code, 0, "{name}/{args:?}: {result:?}");
            assert!(result.stderr.is_empty(), "{result:?}");
            if args.contains(&"--show-object=3") {
                assert!(
                    result.stdout.contains("/MediaBox [ 0 0 200 160 ]"),
                    "{}",
                    result.stdout
                );
                assert!(
                    result.stdout.contains(if name == "new-old" {
                        "/Contents 4 0 R"
                    } else {
                        "/Contents 5 0 R"
                    }),
                    "{}",
                    result.stdout
                );
            }
            if args.contains(&"--raw-stream-data") {
                assert_eq!(
                    result.stdout,
                    if name == "new-old" {
                        "1 0 0 rg 20 30 50 40 re f\n"
                    } else {
                        "0 0 1 rg 100 80 60 30 re f\n"
                    }
                );
            }
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}
