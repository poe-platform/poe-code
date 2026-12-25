use safe_bash_rust::{
    BackendMode, ExecutionBudget, MemoryVfs, Shell, ShellLimits, ShellOptions,
    commands::coreutils::try_run_coreutil,
    vfs::{bytes_to_stream_string, stream_string_to_bytes},
};
use std::sync::Arc;

#[test]
fn expr_matches_every_non_nul_byte_in_c_locale() {
    // Recorded GNU coreutils 9.7 results: every subject byte 1..=255 matches dot.
    // This includes the reported 0xff failure and the passing 0x7f control.
    let fs = MemoryVfs::new().fuse();
    let env = [("LC_ALL".into(), "C".into())].into();
    for byte in 1..=255 {
        let result = try_run_coreutil(
            "expr",
            &[
                "+".into(),
                bytes_to_stream_string(&[byte]),
                ":".into(),
                ".".into(),
            ],
            "",
            "/",
            &env,
            &fs,
            &ExecutionBudget::new(ShellLimits::default(), None),
        )
        .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "1\n", ""),
            "subject byte {byte:#04x}"
        );
    }
}

#[test]
fn expr_counts_subject_units_in_the_selected_locale() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // GNU 9.7 records for é: both length and .* return 2 in C, 1 in C.UTF-8.
    // Additional text covers different widths, combining marks, and the shell's
    // escaped raw-byte code point range without running a reference executable.
    for (subject, bytes, scalars) in [
        ("é", 2, 1),
        ("€", 3, 1),
        ("😀", 4, 1),
        ("éa", 3, 2),
        ("e\u{301}", 3, 2),
        ("你好", 6, 2),
        ("\u{e080}", 3, 1),
    ] {
        for (locale, count) in [("C", bytes), ("C.UTF-8", scalars)] {
            for expression in [format!("'{subject}' : '.*'"), format!("length '{subject}'")] {
                let source = format!("LC_ALL={locale} expr {expression}");
                let result = shell.exec(&source).unwrap();
                assert_eq!(
                    (
                        result.exit_code,
                        result.stdout.as_str(),
                        result.stderr.as_str()
                    ),
                    (0, format!("{count}\n").as_str(), ""),
                    "{source}"
                );
                assert!(!result.used_typescript_bridge, "{source}");
            }
        }
    }
    // Prefix matching and locale precedence use the same character profile.
    for (source, expected) in [
        ("LC_ALL=C.UTF-8 expr match é '.*'", "1\n"),
        ("LC_ALL=C LC_CTYPE=C.UTF-8 expr é : '.*'", "2\n"),
        ("LC_ALL= LC_CTYPE=C.UTF-8 LANG=C expr é : '.*'", "1\n"),
        ("LC_ALL= LC_CTYPE= LANG=C.UTF-8 expr é : '.*'", "1\n"),
    ] {
        let result = shell.exec(source).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{source}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn expr_captures_preserve_original_subject_bytes() {
    let fs = MemoryVfs::new().fuse();
    for (locale, subject, pattern, expected) in [
        ("C", &[0xff][..], r"\(.\)", &[0xff][..]),
        ("C", "é".as_bytes(), r"\(.\)", &[0xc3][..]),
        ("C", "é".as_bytes(), r".\(.\)", &[0xa9][..]),
        ("C", "é".as_bytes(), r"\(.*\)", "é".as_bytes()),
        ("C.UTF-8", "é".as_bytes(), r"\(.\)", "é".as_bytes()),
        ("C.UTF-8", "éx".as_bytes(), r".\(.\)", b"x"),
        ("C.UTF-8", "éé".as_bytes(), r"\(.\)\1", "é".as_bytes()),
        (
            "C.UTF-8",
            "\u{e080}".as_bytes(),
            r"\(.\)",
            "\u{e080}".as_bytes(),
        ),
    ] {
        let result = try_run_coreutil(
            "expr",
            &[bytes_to_stream_string(subject), ":".into(), pattern.into()],
            "",
            "/",
            &[("LC_ALL".into(), locale.into())].into(),
            &fs,
            &ExecutionBudget::new(ShellLimits::default(), None),
        )
        .unwrap();
        assert_eq!(
            result.exit_code, 0,
            "{locale} {subject:?} {pattern}: {result:?}"
        );
        assert_eq!(result.stderr, "");
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            [expected, b"\n"].concat()
        );
    }
}

#[test]
fn expr_non_ascii_subjects_preserve_resource_limits() {
    let fs = MemoryVfs::new().fuse();
    for locale in ["C", "C.UTF-8"] {
        for failure in ["work", "memory", "cancel"] {
            let mut limits = ShellLimits::default();
            match failure {
                "work" => limits.max_loop_iterations = 1,
                "memory" => limits.max_memory_bytes = 1,
                _ => (),
            }
            let budget = ExecutionBudget::new(limits, None);
            if failure == "cancel" {
                budget.cancel_token.cancel();
            }
            let result = try_run_coreutil(
                "expr",
                &["éé".into(), ":".into(), r"\(.*\)".into()],
                "",
                "/",
                &[("LC_ALL".into(), locale.into())].into(),
                &fs,
                &budget,
            )
            .unwrap();
            let message = match failure {
                "work" => "maxLoopIterations",
                "memory" => "Memory budget exceeded",
                _ => "cancelled",
            };
            assert_eq!(result.exit_code, 2, "{locale} {failure}: {result:?}");
            assert_eq!(result.stdout, "");
            assert!(
                result.stderr.contains(message),
                "{locale} {failure}: {result:?}"
            );
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
    let mut shell = Shell::new(
        Arc::new(fs),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 1,
        ..Default::default()
    });
    assert!(
        shell
            .exec(r"LC_ALL=C.UTF-8 expr é : '\(.\)'")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
}
