use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn forced_match_color_uses_recorded_gnu_bytes() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // GNU grep 3.11's captured output, including erase-to-end-of-line escapes.
    for (command, input, expected, code) in [
        (
            "grep --color=always hit",
            "none\nhit\n",
            "\x1b[01;31m\x1b[Khit\x1b[m\x1b[K\n",
            0,
        ),
        (
            "grep --colour=always 'h[it]*'",
            "pre hit hit!\n",
            "pre \x1b[01;31m\x1b[Khit\x1b[m\x1b[K \x1b[01;31m\x1b[Khit\x1b[m\x1b[K!\n",
            0,
        ),
        (
            "grep --color=always -Fo hit",
            "pre hit hit!\n",
            "\x1b[01;31m\x1b[Khit\x1b[m\x1b[K\n\x1b[01;31m\x1b[Khit\x1b[m\x1b[K\n",
            0,
        ),
        (
            "grep --color=always -F -e hit -e miss",
            "hit miss\n",
            "\x1b[01;31m\x1b[Khit\x1b[m\x1b[K \x1b[01;31m\x1b[Kmiss\x1b[m\x1b[K\n",
            0,
        ),
        (
            "grep --color=always -i hit",
            "HIT\n",
            "\x1b[01;31m\x1b[KHIT\x1b[m\x1b[K\n",
            0,
        ),
        (
            "grep --color=always -z hit",
            "hit\0none\0",
            "\x1b[01;31m\x1b[Khit\x1b[m\x1b[K\0",
            0,
        ),
        ("grep --color=always ''", "hit\n", "hit\n", 0),
        ("grep --color=always hit", "none\n", "", 1),
        ("grep --color=always -v hit", "hit\nnone\n", "none\n", 0),
        ("grep --color=always -c hit", "hit\nhit\n", "2\n", 0),
        ("grep --color=always -q hit", "hit\n", "", 0),
        (
            "grep --color=always -B1 -v hit",
            "hit\nnone\n",
            "\x1b[01;31m\x1b[Khit\x1b[m\x1b[K\nnone\n",
            0,
        ),
        (
            "grep --color=always -m1 -A1 hit",
            "hit\nhit\nhit\n",
            "\x1b[01;31m\x1b[Khit\x1b[m\x1b[K\n\x1b[01;31m\x1b[Khit\x1b[m\x1b[K\n",
            0,
        ),
        ("grep --color=never hit", "hit\n", "hit\n", 0),
        ("grep --color=auto hit", "hit\n", "hit\n", 0),
        ("grep --color=always --color=never hit", "hit\n", "hit\n", 0),
    ] {
        let result = shell
            .exec_with_options(
                command,
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, code, "{command}: {result:?}");
        assert_eq!(result.stdout.as_bytes(), expected.as_bytes(), "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn forced_color_searches_virtual_files_and_aliases() {
    use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};

    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/a",
        b"none\nhit\n",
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
    for command in [
        "grep", "egrep", "fgrep", "rgrep", "zgrep", "zegrep", "zfgrep",
    ] {
        for source in ["/a", "- < /a"] {
            let result = shell
                .exec(&format!("{command} --color=always hit {source}"))
                .unwrap_or_else(|error| panic!("{command} {source}: {error}"));
            assert_eq!(result.exit_code, 0, "{command}: {result:?}");
            assert_eq!(result.stdout, "\x1b[01;31m\x1b[Khit\x1b[m\x1b[K\n");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn forced_color_keeps_work_memory_and_cancellation_limits() {
    use safe_bash_rust::{ExecutionBudget, ShellLimits, commands::search::try_run_search_command};

    for failure in ["work", "memory", "cancel"] {
        let mut limits = ShellLimits::default();
        match failure {
            "work" => limits.max_loop_iterations = 0,
            "memory" => limits.max_memory_bytes = 128,
            _ => (),
        }
        let budget = ExecutionBudget::new(limits, None);
        if failure == "cancel" {
            budget.cancel_token.cancel();
        }
        let result = try_run_search_command(
            "grep",
            &["--color=always".into(), "hit".into()],
            &format!("{}hit\n", "x".repeat(4096)),
            &mut "/".into(),
            &mut Default::default(),
            &MemoryVfs::new().fuse(),
            &budget,
            |_, _, _, _| panic!("grep must not delegate execution"),
        )
        .unwrap();
        assert_eq!(result.exit_code, 2, "{failure}: {result:?}");
        let message = match failure {
            "work" => "maxLoopIterations",
            "memory" => "Memory budget exceeded",
            _ => "cancelled",
        };
        assert!(result.stderr.contains(message), "{failure}: {result:?}");
        assert_eq!(budget.alloc_guard.current_bytes(), 0, "{failure}");
    }
}

#[test]
fn forced_color_charges_escape_bytes_to_output_limit() {
    use safe_bash_rust::ShellLimits;

    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 16,
        ..Default::default()
    });
    let error = shell
        .exec_with_options(
            "grep --color=always hit",
            ExecOptions {
                stdin: Some("hit\n".into()),
                ..Default::default()
            },
        )
        .unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
}
