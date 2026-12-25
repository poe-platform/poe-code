use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn file_actions_write_selected_paths_and_preserve_short_circuiting() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("mkdir -p tree/sub; touch tree/a tree/sub/b; ln -s a tree/link")
            .unwrap()
            .exit_code,
        0
    );
    // Newline/NUL bytes follow the recorded GNU findutils 4.9.0 reference.
    // The remaining cases exercise action composition in the virtual tree.
    for (expression, stdout, contents) in [
        ("-type f -fprint result", "", "tree/a\ntree/sub/b\n"),
        ("-type f -fprint0 result", "", "tree/a\0tree/sub/b\0"),
        ("-false -a -fprint result", "", ""),
        ("-true -o -fprint0 result", "", ""),
        ("-quit -fprint result", "", ""),
        (
            "-type f -fprint result -print -quit",
            "tree/a\n",
            "tree/a\n",
        ),
        ("-name sub -prune -o -type f -fprint result", "", "tree/a\n"),
        (
            "-maxdepth 0 -fprint result -fprint0 ./result",
            "",
            "tree\ntree\0",
        ),
    ] {
        let result = shell.exec(&format!("find tree {expression}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, stdout, ""),
            "{expression}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(fs.as_ref(), b"/result", &Default::default())).unwrap(),
            contents.as_bytes(),
            "{expression}"
        );
    }
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}

#[test]
fn file_actions_create_and_truncate_during_parsing_and_close_after_errors() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (command, code) in [
        ("find / -false -fprint result", 0),
        ("find / -fprint result -unsupported", 2),
        ("find / -fprint result -fprint missing/out", 1),
        ("find / -fprint result -delete -prune", 1),
        ("find missing -fprint result", 1),
        ("find / -fprint result ')'", 2),
    ] {
        assert_eq!(shell.exec("printf stale >result").unwrap().exit_code, 0);
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, code, "{command}: {result:?}");
        assert_eq!(
            run_fuse_future(read_fuse_file(fs.as_ref(), b"/result", &Default::default())).unwrap(),
            b"",
            "{command}"
        );
    }
    for action in ["-fprint", "-fprint0"] {
        let result = shell.exec(&format!("find / {action}")).unwrap();
        assert_eq!(result.exit_code, 2);
        assert_eq!(
            result.stderr,
            format!("find: {action} requires an argument\n")
        );
    }
    let result = shell.exec("find / -false -fprint /etc/passwd").unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(result.stderr.contains("ENOENT"));
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}

#[test]
fn file_actions_charge_output_and_filesystem_budgets() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (limit, succeeds) in [(2, true), (1, false)] {
        shell.set_limits(ShellLimits {
            max_output_bytes: limit,
            ..Default::default()
        });
        let result = shell.exec("find / -maxdepth 0 -fprint result");
        if succeeds {
            let result = result.unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "", "")
            );
        } else {
            assert!(result.unwrap_err().contains("maxOutputBytes"));
        }
    }
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 1,
        ..Default::default()
    });
    assert!(
        shell
            .exec("find / -fprint result")
            .unwrap_err()
            .contains("maxFileSystemOperations")
    );
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}

#[test]
fn file_actions_preserve_filename_bytes_and_retain_open_destinations() {
    use safe_bash_rust::vfs::bytes_to_stream_string;
    use safe_bash_rust::vfs::fuse_runtime::write_fuse_file;
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/\xc3\xa9\n",
        b"",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let command = bytes_to_stream_string(b"find '/\xc3\xa9\n' -fprint0 '/\xc3\xbe'");
    let result = shell.exec(&command).unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "", "")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            fs.as_ref(),
            b"/\xc3\xbe",
            &Default::default()
        ))
        .unwrap(),
        b"/\xc3\xa9\n\0"
    );
    let result = shell
        .exec("find / -maxdepth 0 -exec mv result moved \\; -fprint result")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "", "")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(fs.as_ref(), b"/moved", &Default::default())).unwrap(),
        b"/\n"
    );
    assert!(run_fuse_future(read_fuse_file(fs.as_ref(), b"/result", &Default::default())).is_err());
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}

#[test]
fn file_actions_release_handles_after_success_parse_and_quota_failures() {
    let storage = MemoryVfs::new();
    // Active handles consume entries: repeated commands must not accumulate them.
    storage.set_max_entries(16);
    storage.set_max_file_bytes(1);
    let fs = Arc::new(storage.fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for _ in 0..32 {
        for (command, code, error) in [
            ("find / -false -fprint result", 0, ""),
            (
                "find / -fprint result -unsupported",
                2,
                "unsupported expression",
            ),
            ("find / -maxdepth 0 -fprint result", 1, "EFBIG"),
            ("find / -fprint result -fprint missing/out", 1, "ENOENT"),
        ] {
            let result = shell.exec(command).unwrap();
            assert_eq!(result.exit_code, code, "{command}: {result:?}");
            assert!(result.stderr.contains(error), "{command}: {result:?}");
            assert!(result.stdout.is_empty());
        }
    }
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}
