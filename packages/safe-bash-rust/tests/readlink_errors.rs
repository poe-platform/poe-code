use safe_bash_rust::vfs::fuse::FuseAttributes;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn readlink_warns_about_multiple_no_newline_operands_even_when_quiet() {
    let fs = MemoryVfs::new();
    for path in [b"/link".as_slice(), b"/link2"] {
        run_fuse_future(symlink_fuse_path(
            &fs.fuse(),
            b"file",
            path,
            &Default::default(),
        ))
        .unwrap();
    }
    let mut sh = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for quiet in [
        "", "-v", "-q", "-s", "--quiet", "--silent", "-v -q", "-v -s",
    ] {
        for (zero, separator) in [("", "\n"), ("-z", "\0")] {
            for (operands, stdout, status, warning) in [
                (
                    "/link /link2",
                    format!("file{separator}file{separator}"),
                    0,
                    true,
                ),
                ("/link", "file".to_owned(), 0, false),
            ] {
                let script =
                    format!("unset POSIXLY_CORRECT; readlink -n {quiet} {zero} {operands}");
                let result = sh.exec(&script).unwrap();
                assert_eq!(result.exit_code, status, "{script}");
                assert_eq!(result.stdout, stdout, "{script}");
                assert_eq!(
                    result.stderr,
                    if warning {
                        "readlink: ignoring --no-newline with multiple arguments\n"
                    } else {
                        ""
                    },
                    "{script}"
                );
                assert!(!result.used_typescript_bridge, "{script}");
            }
        }
    }
    for quiet in ["-q", "-s", "--quiet", "--silent"] {
        let script = format!("unset POSIXLY_CORRECT; readlink -n {quiet} /link /missing");
        let result = sh.exec(&script).unwrap();
        assert_eq!(result.exit_code, 1, "{script}");
        assert_eq!(result.stdout, "file\n", "{script}");
        assert_eq!(
            result.stderr, "readlink: ignoring --no-newline with multiple arguments\n",
            "{script}"
        );
    }
}

#[test]
fn readlink_reports_operand_errors_for_posix_or_verbose_mode() {
    let fs = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &fs.fuse(),
        b"/locked",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(setattr_fuse_path(
        &fs.fuse(),
        b"/locked",
        &FuseAttributes {
            mode: Some(0),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &fs.fuse(),
        b"loop",
        b"/loop",
        &Default::default(),
    ))
    .unwrap();
    let mut sh = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = sh.exec("touch /file").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    assert_eq!(setup.stderr, "");
    for operand in [
        "''",
        "-f ''",
        "-e ''",
        "-m ''",
        "/locked/f",
        "/loop/f",
        "/missing",
        "/file",
        "-e /missing",
        "-f /missing/leaf",
    ] {
        let verbose = sh
            .exec(&format!("unset POSIXLY_CORRECT; readlink -v {operand}"))
            .unwrap();
        assert_eq!(verbose.exit_code, 1, "{operand}: {verbose:?}");
        assert!(
            verbose.stderr.starts_with("readlink: "),
            "{operand}: {verbose:?}"
        );
        for (environment, posix) in [
            ("unset POSIXLY_CORRECT;", false),
            ("POSIXLY_CORRECT=1", true),
            ("POSIXLY_CORRECT=''", true),
        ] {
            for (flags, reports_errors) in [
                ("", false),
                ("-q", false),
                ("-s", false),
                ("--quiet", false),
                ("--silent", false),
                ("-v -q", false),
                ("-v -s", false),
                ("--verbose --quiet", false),
                ("--verbose --silent", false),
                ("-v", true),
                ("-q -v", true),
                ("-s -v", true),
            ] {
                let script = format!("{environment} readlink {flags} {operand}");
                let result = sh.exec(&script).unwrap();
                assert_eq!(result.exit_code, 1, "{script}: {result:?}");
                assert_eq!(result.stdout, "", "{script}");
                assert_eq!(
                    result.stderr,
                    if posix || reports_errors {
                        verbose.stderr.as_str()
                    } else {
                        ""
                    },
                    "{script}"
                );
                assert!(!result.used_typescript_bridge, "{script}");
            }
        }
    }
}

#[test]
fn readlink_canonicalization_rejects_empty_operands_and_continues() {
    let fs = MemoryVfs::new();
    let mut sh = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = sh
        .exec("unset POSIXLY_CORRECT; mkdir /workspace; cd /workspace; touch file; ln -s file link")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    assert_eq!(setup.stderr, "");

    // Recorded GNU coreutils results: empty names fail without output; valid
    // neighbors still print, and the command retains the failure status.
    for mode in ["-f", "-e", "-m"] {
        for (operands, stdout, status) in [
            ("''", "", 1),
            (". '' link", "/workspace\n/workspace/file\n", 1),
            ("'' . link", "/workspace\n/workspace/file\n", 1),
            (". link ''", "/workspace\n/workspace/file\n", 1),
            (". link", "/workspace\n/workspace/file\n", 0),
            ("/workspace/file", "/workspace/file\n", 0),
        ] {
            let script = format!("readlink {mode} {operands}");
            let result = sh.exec(&script).unwrap();
            assert_eq!(result.exit_code, status, "{script}: {result:?}");
            assert_eq!(result.stdout, stdout, "{script}");
            assert_eq!(result.stderr, "", "{script}");
            assert!(!result.used_typescript_bridge, "{script}");
        }
    }
}
