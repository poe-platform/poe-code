use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell(a: &str, b: &str) -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/a.md",
        a.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/b.md",
        b.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let sh = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (sh, fs)
}

#[test]
fn markdown_operands_preserve_paragraph_boundaries() {
    for flag in ["", "--file-scope"] {
        for (a, b, expected) in [
            ("a", "b", "a\n\nb\n"),
            ("a\n", "b\n", "a\n\nb\n"),
            ("a\r\n", "b\r\n", "a\n\nb\n"),
            ("", "b", "b\n"),
            ("a", "", "a\n"),
            ("# A", "# B", "A\n\nB\n"),
        ] {
            let (mut sh, _) = shell(a, b);
            let result = sh
                .exec(&format!("pandoc -f markdown -t plain /a.md /b.md {flag}"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(result.stdout, expected, "{a:?} {b:?} {flag}");
        }
    }
}

#[test]
fn file_scope_parses_independent_lists() {
    for (flag, count) in [("", 1), ("--file-scope", 2)] {
        let (mut sh, _) = shell("- a", "- b");
        let result = sh
            .exec(&format!("pandoc -f markdown -t json /a.md /b.md {flag}"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(
            result.stdout.matches("BulletList").count(),
            count,
            "{}",
            result.stdout
        );
    }
}

#[test]
fn stdin_order_and_failed_reads_preserve_destination() {
    for flag in ["", "--file-scope"] {
        for (operands, expected) in [
            ("/a.md - /b.md", "a\n\ns\n\nb\n"),
            ("- /a.md", "s\n\na\n"),
            ("/a.md", "a\n"),
        ] {
            let (mut sh, _) = shell("a", "b");
            let result = sh
                .exec_with_options(
                    &format!("pandoc -f markdown -t plain {operands} {flag}"),
                    ExecOptions {
                        stdin: Some("s".into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(result.stdout, expected);
        }
        let (mut sh, fs) = shell("a", "b");
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.txt",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let result = sh
            .exec(&format!(
                "pandoc -f markdown -t plain /a.md /missing.md -o /out.txt {flag}"
            ))
            .unwrap();
        assert_ne!(result.exit_code, 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.txt", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
}

#[test]
fn variable_operands_match_recorded_pandoc() {
    // Pandoc 3.15: all four spellings return (0, "Hello\n", "") for stdin "Hello".
    for option in [
        "-V lang=en",
        "-Vlang=en",
        "--variable lang=en",
        "--variable=lang=en",
        "-V 'lang=日本語 = *'",
        "-V --columns",
        "-V ''",
    ] {
        let (mut sh, _) = shell("", "");
        let result = sh
            .exec_with_options(
                &format!("pandoc -f markdown -t plain {option}"),
                ExecOptions {
                    stdin: Some("Hello".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "Hello\n", ""),
            "{option}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn missing_variable_operand_preserves_destination() {
    // Recorded Pandoc 3.15 missing -V argument diagnostic, including its backtick.
    for option in ["-V", "--variable"] {
        for output in ["", "-o /b.md", "-o /new.txt"] {
            let (mut sh, fs) = shell("Hello", "KEEP");
            let result = sh
                .exec(&format!(
                    "pandoc -f markdown -t plain /a.md {output} {option}"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 6, "{output} {option}: {result:?}");
            assert_eq!(result.stdout, "");
            assert_eq!(
                result.stderr,
                format!(
                    "option `{option}' requires an argument KEY[=VALUE]\nTry pandoc --help for more information.\n"
                )
            );
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/b.md", &Default::default())).unwrap(),
                b"KEEP"
            );
            assert!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/new.txt", &Default::default()))
                    .is_err()
            );
        }
    }
}
