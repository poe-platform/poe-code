use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn native_pcre_assertions_preserve_match_bytes_and_status() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU grep 3.11 / ripgrep PCRE results; no host processes are needed.
    for command in ["grep -P", "rg -P"] {
        for (flags, pattern, input, stdout, status) in [
            ("", "(?<=a)b", "ab\nac\n", "ab\n", 0),
            ("-o", "(?<=a)b", "ab\nac\n", "b\n", 0),
            ("-o", "(?<=a)b", "ab ab\n", "b\nb\n", 0),
            ("", "(?<=a)b", "b\nac\n", "", 1),
            ("-o", "(?<=a)b", "b\nac\n", "", 1),
            ("-v", "(?<=a)b", "ab\nac\n", "ac\n", 0),
            ("-o", "(?<!a)b", "ab\ncb\nb\n", "b\nb\n", 0),
            ("", "(?<!a)b", "ab\n", "", 1),
            ("-o", "(?<=ab|cd)e", "abe\ncde\nace\n", "e\ne\n", 0),
            ("-o", "(?<=é)b", "éb\n", "b\n", 0),
            ("-o", "a(?=b)", "ab\nac\n", "a\n", 0),
            ("-o", "a(?!b)", "ab\nac\n", "a\n", 0),
        ] {
            let script = format!("{command} {flags} '{pattern}'");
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
            assert_eq!(result.stdout.as_bytes(), stdout.as_bytes(), "{script}");
            assert_eq!(result.stderr, "", "{script}");
            assert!(!result.used_typescript_bridge, "{script}");
        }
    }
}

#[test]
fn native_pcre_selection_preserves_default_and_literal_modes() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (command, status, stdout) in [
        ("grep --perl-regexp", 0, "ab\n"),
        ("rg --pcre2", 0, "ab\n"),
        ("rg -P --no-pcre2", 2, ""),
        ("rg --no-pcre2 -P", 0, "ab\n"),
        ("grep -E", 2, ""),
        ("rg", 2, ""),
        ("grep -F", 0, "(?<=a)b\n"),
        ("rg -P -F", 0, "(?<=a)b\n"),
    ] {
        let script = format!("{command} '(?<=a)b'");
        let result = shell
            .exec_with_options(
                &script,
                ExecOptions {
                    stdin: Some("ab\n(?<=a)b\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, status, "{script}: {result:?}");
        assert_eq!(result.stdout.as_bytes(), stdout.as_bytes(), "{script}");
        assert_eq!(result.stderr.is_empty(), status != 2, "{script}");
        assert!(!result.used_typescript_bridge, "{script}");
    }
}

#[test]
fn native_pcre_matching_respects_work_limits() {
    for (command, pattern) in [
        ("grep -P", "(?<=a)b"),
        ("rg -P", "(?<=a)b"),
        ("grep -P", r"ab\n?"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.set_limits(safe_bash_rust::ShellLimits {
            max_loop_iterations: 20,
            ..Default::default()
        });
        let result = shell.exec_with_options(
            &format!("{command} -o '{pattern}'"),
            ExecOptions {
                stdin: Some("ab ".repeat(100)),
                ..Default::default()
            },
        );
        let error = match result {
            Err(error) => error,
            Ok(output) => {
                assert_ne!(output.exit_code, 0, "{command}: {output:?}");
                assert!(!output.used_typescript_bridge);
                output.stderr
            }
        };
        assert!(error.contains("maxLoopIterations"), "{command}: {error}");
    }
}

#[test]
fn native_grep_pcre_newlines_match_within_records() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // GNU grep accepts newline escapes but searches one record at a time.
    for (flags, pattern, input, stdout, status) in [
        ("", r"a\n", "a\nb\n", "", 1),
        ("", r"a\nb", "a\nb\n", "", 1),
        ("", r"a[\n]b", "a\nb\n", "", 1),
        ("", r"a\n|b", "a\nb\n", "b\n", 0),
        ("", r"a\n?", "a\nb\n", "a\n", 0),
        ("", r"a\tb", "a\tb\n", "a\tb\n", 0),
        ("-z", r"a\n", "a\nb\0", "a\nb\0", 0),
        ("-zo", r"a\nb", "a\nb\0", "a\nb\0", 0),
        ("-z", r"a[\n]b", "a\nb\0", "a\nb\0", 0),
    ] {
        let script = format!("grep -P {flags} '{pattern}'");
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
        assert_eq!(result.stdout.as_bytes(), stdout.as_bytes(), "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert!(!result.used_typescript_bridge, "{script}");
    }
}
