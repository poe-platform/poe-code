use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    let fs = MemoryVfs::new();
    for (path, bytes) in [
        (b"/left".as_slice(), b"a\n"),
        (b"/right".as_slice(), b"b\n"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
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
fn oversized_positive_join_fields_are_absent() {
    // Recorded GNU coreutils 9.7 tests/join/join.pl bigfield1/bigfield2:
    // inputs "a\n" and "b\n", stdout " a b\n", empty stderr, status 0.
    for options in [
        "-1 18446744073709551616 -2 2",
        "-1 2 -2 18446744073709551616",
        "-j 18446744073709551616",
        "-1 +18446744073709551616 -2 2",
        "-1 9999999999999999999999999999999999999999 -2 2",
        "-1 2 -2 2",
        "-1 18446744073709551615 -2 2",
    ] {
        let result = shell().exec(&format!("join {options} left right")).unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {}", result.stderr);
        assert_eq!(result.stdout, " a b\n", "{options}");
        assert_eq!(result.stderr, "", "{options}");
    }
}

#[test]
fn oversized_output_fields_use_the_empty_field_replacement() {
    for (options, expected) in [
        ("-o 1.18446744073709551616,2.1", " b\n"),
        ("-e missing -o 1.18446744073709551616,2.1", "missing b\n"),
    ] {
        let result = shell()
            .exec(&format!("join -j 2 {options} left right"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{options}");
        assert_eq!(result.stderr, "", "{options}");
    }
}

#[test]
fn ordinary_fields_still_select_keys() {
    let result = shell().exec("join -1 1 -2 1 left right").unwrap();
    assert_eq!(result.exit_code, 0);
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");
    let result = shell().exec("join -j 1 left left").unwrap();
    assert_eq!(result.exit_code, 0);
    assert_eq!(result.stdout, "a\n");
    assert_eq!(result.stderr, "");
}

#[test]
fn zero_negative_and_malformed_fields_remain_invalid() {
    for field in ["0", "000", "-1", "+", "", "18446744073709551616x"] {
        let result = shell()
            .exec(&format!("join -1 '{field}' left right"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{field}");
        assert_eq!(result.stdout, "", "{field}");
        assert!(
            result.stderr.contains("invalid field"),
            "{field}: {}",
            result.stderr
        );
    }
}
