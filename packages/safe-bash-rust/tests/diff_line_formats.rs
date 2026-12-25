use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell(old: &[u8], new: &[u8]) -> Shell {
    let fs = MemoryVfs::new();
    for (name, bytes) in [("/old", old), ("/new", new)] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            name.as_bytes(),
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn diff_custom_line_prefixes_preserve_newlines() {
    // GNU diffutils 3.10 line-prefix projection, including unterminated lines.
    for (old, new, expected, status) in [
        ("a\nb\n", "a\nc\n", " a\n-b\n+c\n", 1),
        ("a\nb", "a\nc", " a\n-b+c", 1),
        ("a\n", "a", "-a\n+a", 1),
        ("", "new", "+new", 1),
        ("old", "", "-old", 1),
        ("same", "same", " same", 0),
        ("same\n", "same\n", " same\n", 0),
        ("", "", "", 0),
    ] {
        let mut shell = shell(old.as_bytes(), new.as_bytes());
        for options in [
            "--old-line-format=-%L --new-line-format=+%L '--unchanged-line-format= %L'",
            "--old-line-format '-%L' --new-line-format '+%L' --unchanged-line-format ' %L'",
        ] {
            let result = shell.exec(&format!("diff {options} old new")).unwrap();
            assert_eq!(result.exit_code, status, "{options}: {result:?}");
            assert_eq!(result.stdout, expected, "{old:?} -> {new:?}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn diff_individual_formats_default_to_complete_lines() {
    let mut shell = shell(b"a\nb", b"a\nc");
    for (options, expected) in [
        ("--old-line-format=-%L", "a\n-bc\n"),
        (
            "--old-line-format= --new-line-format= --unchanged-line-format=",
            "",
        ),
        ("--new-line-format=+%L", "a\nb\n+c"),
        ("'--unchanged-line-format= %L'", " a\nb\nc\n"),
        (
            "--old-line-format= --unchanged-line-format= --new-line-format=%L",
            "c",
        ),
        (
            "--old-line-format='%%[%l]' --new-line-format= --unchanged-line-format=",
            "%[b]",
        ),
    ] {
        let result = shell.exec(&format!("diff {options} old new")).unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stdout, expected, "{options}");
        assert_eq!(result.stderr, "");
    }
}

#[test]
fn diff_custom_lines_preserve_bytes() {
    let mut shell = shell(b"same\r\n\xff\n", b"same\r\n\xfe");
    let result = shell.exec("diff --old-line-format=-%L --new-line-format=+%L '--unchanged-line-format= %L' old new").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(
        stream_string_to_bytes(&result.stdout),
        b" same\r\n-\xff\n+\xfe"
    );
    assert_eq!(result.stderr, "");
}

#[test]
fn diff_line_formats_reject_missing_and_conflicting_options() {
    let mut shell = shell(b"a\n", b"b\n");
    for options in [
        "--old-line-format",
        "--new-line-format",
        "--unchanged-line-format",
        "-u --old-line-format=%L",
        "--new-line-format=%L --normal",
        "--old-line-format=a --old-line-format=b",
    ] {
        let result = shell.exec(&format!("diff old new {options}")).unwrap();
        assert_eq!(result.exit_code, 2, "{options}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.starts_with("diff:"));
    }
}

#[test]
fn diff_normal_and_unified_output_stay_unchanged() {
    let mut shell = shell(b"a\nb\n", b"a\nc\n");
    for (options, expected) in [
        ("", "2c2\n< b\n---\n> c\n"),
        ("-u", "--- old\n+++ new\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n"),
    ] {
        let result = shell.exec(&format!("diff {options} old new")).unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stdout, expected);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn diff_custom_lines_compose_with_comparison_flags() {
    for (old, new, options, expected, status) in [
        ("A\n", "a\n", "-i", " A\n", 0),
        ("a\n\nb\n", "a\nb\n", "-B", " a\n \n b\n", 0),
        (
            "same",
            "same",
            "-s",
            " sameFiles old and new are identical\n",
            0,
        ),
        ("same", "same", "-q", "", 0),
        ("old", "new", "-q", "Files old and new differ\n", 1),
        ("a\tb\n", "a\tb\n", "-t", " a       b\n", 0),
    ] {
        let mut shell = shell(old.as_bytes(), new.as_bytes());
        let result = shell.exec(&format!("diff {options} --old-line-format=-%L --new-line-format=+%L '--unchanged-line-format= %L' old new")).unwrap();
        assert_eq!(result.exit_code, status, "{options}: {result:?}");
        assert_eq!(result.stdout, expected, "{options}");
        assert_eq!(result.stderr, "");
    }
}
