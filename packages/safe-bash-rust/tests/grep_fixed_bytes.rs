use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn fixed_pattern_files_preserve_raw_bytes_and_match_offsets() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU grep 3.11 bytes, with NUL and valid UTF-8 controls.
    for (command, pattern, input, expected) in [
        (
            "grep -F",
            &b"\xff\n"[..],
            &b"x\xffy\n"[..],
            &b"1:\xff\n"[..],
        ),
        ("fgrep", b"\xc3\n", b"x\xc3y\n", b"1:\xc3\n"),
        ("grep -F", b"\0\n", b"x\0y\n", b"1:\0\n"),
        ("grep -F", b"\xc3\xa9\n", b"x\xc3\xa9y\n", b"1:\xc3\xa9\n"),
        (
            "grep -F",
            b"\xff\xc3\xa9\n",
            b"x\xff\xc3\xa9y\n",
            b"1:\xff\xc3\xa9\n",
        ),
        (
            "grep -F",
            b"\xff\n\xc3\xa9\n",
            b"x\xc3\xa9\xffy\n",
            b"1:\xc3\xa9\n3:\xff\n",
        ),
    ] {
        for (path, bytes) in [(b"/p".as_slice(), pattern), (b"/a".as_slice(), input)] {
            run_fuse_future(write_fuse_file(
                fs.as_ref(),
                path,
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        for flags in ["-aob", "-aiob"] {
            let script = format!("{command} {flags} -f /p /a");
            let result = shell.exec(&script).unwrap();
            assert_eq!(result.exit_code, 0, "{script}, {pattern:?}: {result:?}");
            assert_eq!(
                stream_string_to_bytes(&result.stdout),
                expected,
                "{script}, {pattern:?}"
            );
            assert_eq!(result.stderr, "", "{script}");
            assert!(!result.used_typescript_bridge);
        }
        let result = shell.exec(&format!("{command} -an -f /p /a")).unwrap();
        assert_eq!(result.exit_code, 0, "{pattern:?}: {result:?}");
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            [b"1:".as_slice(), input].concat()
        );
    }
}

#[test]
fn invalid_fixed_patterns_do_not_match_reencoded_or_replacement_characters() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/a",
        "ÿÃé�\n".as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    for pattern in [b"\xff\n", b"\xc3\n"] {
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/p",
            pattern,
            &Default::default(),
        ))
        .unwrap();
        // FF is absent; lone C3 matches the original byte at each UTF-8 lead.
        let result = shell.exec("grep -Faob -f /p /a").unwrap();
        let (status, expected) = if pattern[0] == 0xff {
            (1, b"".as_slice())
        } else {
            (0, b"0:\xc3\n2:\xc3\n4:\xc3\n".as_slice())
        };
        assert_eq!(result.exit_code, status, "{pattern:?}: {result:?}");
        assert_eq!(stream_string_to_bytes(&result.stdout), expected);
        assert_eq!(result.stderr, "");
    }
}

#[test]
fn raw_fixed_patterns_keep_work_memory_and_cancellation_limits() {
    use safe_bash_rust::vfs::bytes_to_stream_string;
    use safe_bash_rust::{ExecutionBudget, ShellLimits, commands::search::try_run_search_command};

    let fs = MemoryVfs::new().fuse();
    run_fuse_future(write_fuse_file(
        &fs,
        b"/p",
        b"absent\n\xff\n",
        &Default::default(),
    ))
    .unwrap();
    let input = bytes_to_stream_string(&[b"x".repeat(4096), b"\xff\n".to_vec()].concat());
    for failure in ["work", "memory", "cancel", "none"] {
        let mut limits = ShellLimits::default();
        match failure {
            "work" => limits.max_loop_iterations = 2,
            "memory" => limits.max_memory_bytes = 128,
            _ => (),
        }
        let budget = ExecutionBudget::new(limits, None);
        if failure == "cancel" {
            budget.cancel_token.cancel();
        }
        let result = try_run_search_command(
            "grep",
            &["-Faob".into(), "-f".into(), "/p".into()],
            &input,
            &mut "/".into(),
            &mut Default::default(),
            &fs,
            &budget,
            |_, _, _, _| panic!("grep must not delegate execution"),
        )
        .unwrap();
        if failure == "none" {
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(stream_string_to_bytes(&result.stdout), b"4096:\xff\n");
            assert_eq!(result.stderr, "");
        } else {
            assert_eq!(result.exit_code, 2, "{failure}: {result:?}");
            let message = match failure {
                "work" => "maxLoopIterations",
                "memory" => "Memory budget exceeded",
                _ => "cancelled",
            };
            assert!(result.stderr.contains(message), "{failure}: {result:?}");
        }
        assert_eq!(budget.alloc_guard.current_bytes(), 0, "{failure}");
    }
}
