use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn verbose_copy_reports_only_created_backups() {
    for (options, setup, suffix) in [
        ("-bv", "printf OLD > b", Some("~")),
        ("-v --backup=numbered", "printf OLD > b", Some(".~1~")),
        (
            "-v --backup=numbered",
            "printf OLD > b; printf EARLIER > b.~1~",
            Some(".~2~"),
        ),
        ("-v -S .bak", "printf OLD > b", Some(".bak")),
        ("-bv", "", None),
        ("-v", "printf OLD > b", None),
        ("-v --backup=none", "printf OLD > b", None),
    ] {
        let fs = MemoryVfs::new();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(
            shell
                .exec(&format!("printf PAYLOAD > a; {setup}"))
                .unwrap()
                .exit_code,
            0
        );
        let result = shell.exec(&format!("cp {options} a b")).unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {result:?}");
        assert_eq!(result.stderr, "");
        let annotation = suffix
            .map(|s| format!(" (backup: 'b{s}')"))
            .unwrap_or_default();
        assert_eq!(
            result.stdout,
            format!("'a' -> 'b'{annotation}\n"),
            "{options}"
        );
        for path in ["/a", "/b"] {
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    path.as_bytes(),
                    &Default::default()
                ))
                .unwrap(),
                b"PAYLOAD"
            );
        }
        if let Some(suffix) = suffix {
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    format!("/b{suffix}").as_bytes(),
                    &Default::default()
                ))
                .unwrap(),
                b"OLD"
            );
        }
    }
}

#[test]
fn verbose_backups_preserve_operand_spelling_and_quote_each_name() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("mkdir dest; printf FIRST > 'a b'; printf SECOND > \"c'd\"; printf OLD > 'dest/a b'; printf PREVIOUS > \"dest/c'd\"").unwrap().exit_code, 0);
    let result = shell.exec("cp -bv 'a b' \"c'd\" ./dest").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(
        result.stdout,
        "'a b' -> './dest/a b' (backup: './dest/a b~')\n\"c'd\" -> \"./dest/c'd\" (backup: \"./dest/c'd~\")\n"
    );
    for (path, contents) in [
        ("/dest/a b", "FIRST"),
        ("/dest/c'd", "SECOND"),
        ("/dest/a b~", "OLD"),
        ("/dest/c'd~", "PREVIOUS"),
    ] {
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                path.as_bytes(),
                &Default::default()
            ))
            .unwrap(),
            contents.as_bytes()
        );
    }
}

#[test]
fn backup_annotation_counts_toward_output_budget_and_honors_cancellation() {
    let expected = "'a' -> 'b' (backup: 'b~')\n";
    for limit in [expected.len() - 1, expected.len()] {
        let fs = MemoryVfs::new();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(
            shell
                .exec("printf PAYLOAD > a; printf OLD > b")
                .unwrap()
                .exit_code,
            0
        );
        let cancel = safe_bash_rust::CancellationToken::new();
        cancel.cancel();
        assert!(
            shell
                .exec_cancellable("cp -bv a b", Default::default(), cancel)
                .unwrap_err()
                .contains("cancelled")
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/b", &Default::default())).unwrap(),
            b"OLD"
        );
        assert!(stat_fuse_path(&fs.fuse(), b"/b~", &Default::default()).is_err());
        shell.set_limits(safe_bash_rust::ShellLimits {
            max_output_bytes: limit,
            ..Default::default()
        });
        let result = shell.exec("cp -bv a b");
        if limit < expected.len() {
            assert!(result.unwrap_err().contains("maxOutputBytes"));
        } else {
            let result = result.unwrap();
            assert_eq!(result.exit_code, 0);
            assert_eq!(result.stdout, expected);
            assert_eq!(result.stderr, "");
        }
    }
}
