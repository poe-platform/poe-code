use safe_bash_rust::vfs::fuse::FuseAttributes;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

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
