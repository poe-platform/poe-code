use safe_bash_rust::commands::coreutils::try_run_coreutil;
use safe_bash_rust::vfs::{bytes_to_stream_string, stream_string_to_bytes};
use safe_bash_rust::{BackendMode, ExecutionBudget, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn iso_options_match_recorded_dos2unix_751_results() {
    // Original dos2unix/unix2dos 7.5.1, LC_ALL=C.UTF-8. References are recorded;
    // tests execute only the Rust implementation, with byte-preserving input.
    let mut failures = Vec::new();
    for (command, input, expected) in [
        ("dos2unix", &b"\x82\r\n"[..], &b"\xe9\n"[..]),
        ("unix2dos", &b"\xe9\n"[..], &b"\x82\r\n"[..]),
    ] {
        for args in [vec!["-iso"], vec!["-c", "iso"], vec!["--convmode", "ISO"]] {
            let result = try_run_coreutil(
                command,
                &args.iter().map(|arg| (*arg).into()).collect::<Vec<_>>(),
                &bytes_to_stream_string(input),
                "/",
                &Default::default(),
                &MemoryVfs::new().fuse(),
                &ExecutionBudget::default(),
            )
            .unwrap();
            let stderr =
                format!("{command}: active code page: 0\n{command}: using code page 437.\n");
            if result.exit_code != 0
                || stream_string_to_bytes(&result.stdout) != expected
                || result.stderr != stderr
            {
                failures.push(format!("{command} {args:?}: {result:?}"));
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn iso_conversion_stays_native_through_virtual_files_and_redirection() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec(
        "printf '\\202\\r\\n' > /input; dos2unix -q -iso -n /input /latin && unix2dos -q -iso -O /latin > /output && cat /output"
    ).unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(stream_string_to_bytes(&result.stdout), b"\x82\r\n");
    assert_eq!(result.stderr, "");
}

#[test]
fn every_high_byte_matches_recorded_code_page_tables() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/line-ending-iso.json")).unwrap();
    for command in ["dos2unix", "unix2dos"] {
        for page in [437, 850, 860, 863, 865, 1252] {
            let result = try_run_coreutil(
                command,
                &["-q".into(), format!("-{page}")],
                &bytes_to_stream_string(&(128..=255).collect::<Vec<u8>>()),
                "/",
                &Default::default(),
                &MemoryVfs::new().fuse(),
                &ExecutionBudget::default(),
            )
            .unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{command} -{page}"
            );
            let hex = stream_string_to_bytes(&result.stdout)
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>();
            assert_eq!(
                hex,
                fixture[command][page.to_string()].as_str().unwrap(),
                "{command} -{page}"
            );
        }
    }
}

#[test]
fn iso_selection_preserves_neighboring_flags_and_diagnostics() {
    for command in ["dos2unix", "unix2dos"] {
        for (args, expected, messages) in [
            (vec![], 0x9b, ""),
            (
                vec!["-q", "-850"],
                if command == "dos2unix" { 0xf8 } else { b'.' },
                "",
            ),
            (
                vec!["-q", "-850", "-iso"],
                if command == "dos2unix" { 0xa2 } else { b'.' },
                "",
            ),
            (vec!["-q", "-iso", "-ascii"], 0x9b, ""),
            (vec!["-q", "-iso", "-c", "ascii"], 0x9b, ""),
            (vec!["-q", "-iso", "-7"], b' ', ""),
            (vec!["-q", "-iso", "-c", "7bit"], b' ', ""),
            (
                vec!["-iso", "-q"],
                if command == "dos2unix" { 0xa2 } else { b'.' },
                "active code page: 0\n",
            ),
            (vec!["-iso", "-ascii"], 0x9b, "active code page: 0\n"),
            (
                vec!["-850"],
                if command == "dos2unix" { 0xf8 } else { b'.' },
                "using code page 850.\n",
            ),
        ] {
            let result = try_run_coreutil(
                command,
                &args.iter().map(|s| (*s).into()).collect::<Vec<_>>(),
                &bytes_to_stream_string(b"\x9b\r\n"),
                "/",
                &Default::default(),
                &MemoryVfs::new().fuse(),
                &ExecutionBudget::default(),
            )
            .unwrap();
            assert_eq!(result.exit_code, 0, "{command} {args:?}: {result:?}");
            let output = if command == "dos2unix" {
                vec![expected, 10]
            } else {
                vec![expected, 13, 10]
            };
            assert_eq!(
                stream_string_to_bytes(&result.stdout),
                output,
                "{command} {args:?}"
            );
            assert_eq!(
                result.stderr,
                if messages.is_empty() {
                    String::new()
                } else {
                    format!("{command}: {messages}")
                },
                "{command} {args:?}"
            );
        }
        let result = try_run_coreutil(
            command,
            &["-q".into(), "-iso".into(), "-r".into()],
            &bytes_to_stream_string(b"\xef\xbb\xbf\xc3\xa9\r\n"),
            "/",
            &Default::default(),
            &MemoryVfs::new().fuse(),
            &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            if command == "dos2unix" {
                &b"\xc3\xa9\n"[..]
            } else {
                &b"\xc3\xa9\r\n"[..]
            }
        );
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    }
}

#[test]
fn iso_conversion_obeys_work_memory_output_and_cancellation_budgets() {
    for failure in ["work", "memory", "output", "cancel"] {
        let mut limits = ShellLimits::default();
        match failure {
            "work" => limits.max_loop_iterations = 1,
            "memory" => limits.max_memory_bytes = 1,
            "output" => limits.max_output_bytes = 1,
            _ => (),
        }
        let budget = ExecutionBudget::new(limits, None);
        if failure == "cancel" {
            budget.cancel_token.cancel();
        }
        let result = try_run_coreutil(
            "dos2unix",
            &["-q".into(), "-iso".into()],
            &bytes_to_stream_string(b"\x82\x82\r\n"),
            "/",
            &Default::default(),
            &MemoryVfs::new().fuse(),
            &budget,
        )
        .unwrap();
        assert_ne!(result.exit_code, 0, "{failure}: {result:?}");
        assert!(result.stdout.is_empty(), "{failure}: {result:?}");
        let message = match failure {
            "work" => "maxLoopIterations",
            "memory" => "Memory budget exceeded",
            "output" => "maxOutputBytes",
            _ => "cancelled",
        };
        assert!(result.stderr.contains(message), "{failure}: {result:?}");
        assert_eq!(budget.alloc_guard.current_bytes(), 0, "{failure}");
    }
}

#[test]
fn iso_file_conversion_preserves_inputs_and_refuses_over_budget_writes() {
    use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
    let fs = MemoryVfs::new().fuse();
    for (path, bytes) in [
        (b"/input".as_slice(), b"\x82\r\n".as_slice()),
        (b"/output", b"keep"),
    ] {
        run_fuse_future(write_fuse_file(&fs, path, bytes, &Default::default())).unwrap();
    }
    for args in [
        vec!["-q", "-iso", "-n", "/input", "/output"],
        vec!["-q", "-iso", "/input"],
    ] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_output_bytes: 1,
                ..Default::default()
            },
            None,
        );
        let result = try_run_coreutil(
            "dos2unix",
            &args.into_iter().map(String::from).collect::<Vec<_>>(),
            "",
            "/",
            &Default::default(),
            &fs,
            &budget,
        )
        .unwrap();
        assert_ne!(result.exit_code, 0);
        assert!(result.stderr.contains("maxOutputBytes"), "{result:?}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/input", &Default::default())).unwrap(),
            b"\x82\r\n"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/output", &Default::default())).unwrap(),
            b"keep"
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
    for limit in [3, 4] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_output_bytes: limit,
                ..Default::default()
            },
            None,
        );
        let result = try_run_coreutil(
            "dos2unix",
            &["-q", "-iso", "-O", "/input", "/input"].map(String::from),
            "",
            "/",
            &Default::default(),
            &fs,
            &budget,
        )
        .unwrap();
        if limit == 4 {
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert_eq!(stream_string_to_bytes(&result.stdout), b"\xe9\n\xe9\n");
        } else {
            assert_ne!(result.exit_code, 0);
            assert!(result.stderr.contains("maxOutputBytes"), "{result:?}");
        }
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
