use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn join_default_order_matches_recorded_gnu_cases() {
    // GNU coreutils 9.7 tests/join/join.pl: chkodr-7, chkodr-8, 10b,
    // chkodr-1 and chkodr-4, plus the recorded trailing-blank regression.
    // https://github.com/coreutils/coreutils/blob/v9.7/tests/join/join.pl
    // Reference tools are never invoked by this test.
    for (name, options, left, right, stdout) in [
        ("chkodr-8", "", "2 a\n1 b\n", "", ""),
        ("empty-left", "", "", "2 a\n1 b\n", ""),
        ("empty-unpaired", "-a1", "2 a\n1 b\n", "", "2 a\n1 b\n"),
        ("chkodr-7", "-12", "2 a\n1 b\n", "2 c\n1 d", ""),
        (
            "10b",
            "-a1 -a2 -j3 -e . -o auto",
            "a 1 2\nb 1\nd 1 2\n",
            "a 3 4\nb 3 4\nc 3 4\n",
            "2 a 1 . .\n. b 1 . .\n2 d 1 . .\n4 . . a 3\n4 . . b 3\n4 . . c 3\n",
        ),
        ("trailing-13", "", "k A\n\n", "k X\n", "k A X\n"),
        ("trailing-right", "", "k A\n", "k X\n\n", "k A X\n"),
        (
            "chkodr-1",
            "--check-order",
            " a 1\n b 2\n",
            " a Y\n b Z\n",
            "a 1 Y\nb 2 Z\n",
        ),
        (
            "paired-disorder",
            "",
            " b 1\n a 2\n",
            " b Y\n a Z\n",
            "b 1 Y\na 2 Z\n",
        ),
        (
            "nocheck",
            "--nocheck-order",
            " b 1\n a 2\n",
            " b Y\n c Z\n",
            "b 1 Y\n",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!(
                "printf %s '{left}' > a; printf %s '{right}' > b; join {options} a b"
            ))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, stdout, ""),
            "{name}"
        );
        assert!(!result.used_typescript_bridge, "{name}");
    }
}

#[test]
fn join_keeps_explicit_and_enabled_default_order_checks() {
    for (options, left, right, file) in [
        ("--check-order", "2 a\n1 b\n", "", 1),
        ("--check-order", "", "2 a\n1 b\n", 2),
        ("--check-order", "k A\n\n", "k X\n", 1),
        ("", "a A\nc C\nb B\n", "z Z\n", 1),
        ("", "z Z\n", "a A\nc C\nb B\n", 2),
        ("", "a A\nc C\nb B\n", "b Z\n", 1),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!(
                "printf %s '{left}' > a; printf %s '{right}' > b; join {options} a b"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{options}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            if options.is_empty() {
                format!(
                    "join: file {file} is not in sorted order\njoin: input is not in sorted order\n"
                )
            } else {
                format!("join: EINVAL: file {file} is not in sorted order\n")
            }
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn join_empty_input_still_enforces_input_budget() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("printf '2 a\n1 b\n' > a; : > b")
            .unwrap()
            .exit_code,
        0
    );
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_input_bytes: 4,
        ..Default::default()
    });
    for command in ["join a b", "join b a"] {
        assert!(shell.exec(command).unwrap_err().contains("maxInputBytes"));
    }
}
