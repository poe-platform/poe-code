use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn multiple_fixed_patterns_fit_the_default_work_budget() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/data.txt",
        &b"000000 alpha beta group01\n".repeat(5000),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for script in [
        "grep -F -c group01 /data.txt",
        "grep -F -c -e group01 -e group03 /data.txt",
        "grep -F -c -e group03 -e group01 /data.txt",
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.exit_code, 0, "{script}: {result:?}");
        assert_eq!(result.stdout, "5000\n", "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn fixed_pattern_union_selects_each_record_once() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded outputs, including overlap, duplicates, both hits and no hit.
    for (flags, patterns, input, stdout, status) in [
        ("-c", "-e aba -e ba -e aba", "ababa\nnone\nba\n", "2\n", 0),
        ("-vc", "-e aba -e ba", "ababa\nnone\nba\n", "1\n", 0),
        (
            "-n",
            "-e alpha -e beta",
            "alpha beta\nnone\nbeta",
            "1:alpha beta\n3:beta\n",
            0,
        ),
        ("-c", "-e alpha -e beta", "none\n", "0\n", 1),
        ("-c", "-e absent -e ''", "\nnone\n", "2\n", 0),
        (
            "-zc",
            "-e alpha -e beta",
            "alpha beta\0none\0beta",
            "2\0",
            0,
        ),
        ("-oc", "-e aba -e ba", "ababa\nnone\nba\n", "2\n", 0),
        (
            "-o",
            "-e aba -e ba",
            "ababa\nnone\nba\n",
            "aba\nba\nba\n",
            0,
        ),
        (
            "-wc",
            "-e alpha -e beta",
            "alphabeta\nalpha beta\n",
            "1\n",
            0,
        ),
        ("-xc", "-e alpha -e beta", "alphabeta\nalpha\n", "1\n", 0),
        ("-ic", "-e alpha -e beta", "ALPHA\nBeta\nnone\n", "2\n", 0),
    ] {
        let script = format!("grep -F {flags} {patterns}");
        let result = shell
            .exec_with_options(
                &script,
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, status, "{script}: {result:?}");
        assert_eq!(result.stdout, stdout, "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn fixed_patterns_match_across_input_and_work_chunks() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for offset in [65533, 65535, 65536, 131071] {
        let result = shell
            .exec_with_options(
                "grep -F -c -e absent -e needle",
                ExecOptions {
                    stdin: Some(format!("{}needle\nnone", "x".repeat(offset))),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "offset {offset}: {result:?}");
        assert_eq!(result.stdout, "1\n");
        assert_eq!(result.stderr, "");
    }
}

#[test]
fn fixed_patterns_preserve_work_memory_and_cancellation_limits() {
    use safe_bash_rust::{ExecutionBudget, ShellLimits, commands::search::try_run_search_command};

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
            &[
                "-Fc".into(),
                "-e".into(),
                "absent".into(),
                "-e".into(),
                "hit".into(),
            ],
            &format!("{}hit\n", "x".repeat(4096)),
            &mut "/".into(),
            &mut Default::default(),
            &MemoryVfs::new().fuse(),
            &budget,
            |_, _, _, _| panic!("grep must not delegate execution"),
        )
        .unwrap();
        if failure == "none" {
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "1\n");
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

#[test]
fn extended_regex_keeps_its_work_limit() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let error = shell
        .exec_with_options(
            "egrep -c 'group0[13]'",
            ExecOptions {
                stdin: Some("000000 alpha beta group01\n".repeat(10000)),
                ..Default::default()
            },
        )
        .unwrap_err();
    assert!(error.contains("maxLoopIterations (100000)"), "{error}");
}

#[test]
fn fixed_patterns_preserve_input_and_output_limits() {
    use safe_bash_rust::ShellLimits;

    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/data.txt",
        b"hit\n".repeat(20).as_slice(),
        &Default::default(),
    ))
    .unwrap();
    for input_limit in [true, false] {
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let mut limits = ShellLimits::default();
        let message = if input_limit {
            limits.max_input_bytes = 16;
            "maxInputBytes"
        } else {
            limits.max_output_bytes = 16;
            "maxOutputBytes"
        };
        shell.set_limits(limits);
        let error = shell
            .exec("grep -F -e absent -e hit /data.txt")
            .unwrap_err();
        assert!(error.contains(message), "{error}");
    }
}

#[test]
fn named_input_limits_are_admitted_before_reading() {
    use safe_bash_rust::vfs::fuse::FuseAttributes;
    use safe_bash_rust::vfs::fuse_runtime::{setattr_fuse_path, stat_fuse_path, symlink_fuse_path};
    use safe_bash_rust::ShellLimits;

    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(fs.as_ref(), b"/f", b"abc\na\n", &Default::default())).unwrap();
    run_fuse_future(symlink_fuse_path(fs.as_ref(), b"f", b"/link", &Default::default())).unwrap();
    let mut shell = Shell::new(fs.clone(), ShellOptions {
        mode: BackendMode::NativeOnly,
        ..Default::default()
    });
    for path in ["/f", "/link"] {
        for pattern in ["a", "-E a", "-F -e absent -e a"] {
            let command = format!("grep {pattern} {path}");
            for (operations, input, error) in [(0, 5, "maxFileSystemOperations"), (1, 5, "maxInputBytes")] {
                run_fuse_future(setattr_fuse_path(fs.as_ref(), b"/f", &FuseAttributes {
                    atime_ns: Some(1), mtime_ns: Some(1), ..Default::default()
                }, &Default::default())).unwrap();
                shell.set_limits(ShellLimits {
                    max_filesystem_operations: operations,
                    max_input_bytes: input,
                    ..Default::default()
                });
                assert!(shell.exec(&command).unwrap_err().contains(error), "{command}");
                assert_eq!(stat_fuse_path(fs.as_ref(), b"/f", &Default::default()).unwrap().atime_ns, Some(1), "{command}: {error}");
            }
            shell.set_limits(ShellLimits { max_filesystem_operations: 1, max_input_bytes: 6, ..Default::default() });
            let result = shell.exec(&command).unwrap();
            assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (0, "abc\na\n", ""), "{command}");
            assert!(!result.used_typescript_bridge);
        }
    }
}
