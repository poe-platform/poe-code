use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn rm_force_ignores_empty_names_without_removing_cwd() {
    // Recorded GNU coreutils 9.7 outcomes; diagnostics retain our error format.
    for (args, code, stderr) in [
        ("-f ''", 0, ""),
        ("-rf ''", 0, ""),
        ("-rfv ''", 0, ""),
        ("--force ''", 0, ""),
        ("-if ''", 0, ""),
        ("-f missing", 0, ""),
        ("-rf '' missing", 0, ""),
        ("''", 1, "rm: ENOENT: no such file or directory ''\n"),
        ("-r ''", 1, "rm: ENOENT: no such file or directory ''\n"),
        ("-fi ''", 1, "rm: ENOENT: no such file or directory ''\n"),
        (
            "-rf '' .",
            1,
            "rm: EBUSY: refusing to remove root, '.' or '..' '/work/.'\n",
        ),
        (
            "-rf '' ..",
            1,
            "rm: EBUSY: refusing to remove root, '.' or '..' '/work/..'\n",
        ),
        (
            "-rf '' /",
            1,
            "rm: EBUSY: refusing to remove root, '.' or '..' '/'\n",
        ),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(mkdir_fuse_path(&*fs, b"/work", &Default::default())).unwrap();
        run_fuse_future(mkdir_fuse_path(&*fs, b"/work/dir", &Default::default())).unwrap();
        for path in [b"/work/sentinel".as_slice(), b"/work/dir/child"] {
            run_fuse_future(write_fuse_file(&*fs, path, b"KEEP", &Default::default())).unwrap();
        }
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/work".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell.exec(&format!("rm {args}")).unwrap();
        assert_eq!(result.exit_code, code, "{args}: {}", result.stderr);
        assert_eq!(result.stdout, "", "{args}");
        assert_eq!(result.stderr, stderr, "{args}");
        for path in [b"/work/sentinel".as_slice(), b"/work/dir/child"] {
            assert_eq!(
                run_fuse_future(read_fuse_file(&*fs, path, &Default::default())).unwrap(),
                b"KEEP",
                "{args}"
            );
        }
    }
}

#[test]
fn rm_force_removes_named_files_around_empty_operands() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    for path in [b"/sentinel".as_slice(), b"/a", b"/b"] {
        run_fuse_future(write_fuse_file(&*fs, path, b"KEEP", &Default::default())).unwrap();
    }
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("rm -f '' a '' b ''").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");
    assert_eq!(
        run_fuse_future(read_fuse_file(&*fs, b"/sentinel", &Default::default())).unwrap(),
        b"KEEP"
    );
    for path in [b"/a", b"/b"] {
        assert!(
            stat_fuse_path(&*fs, path, &Default::default())
                .unwrap_err()
                .starts_with("ENOENT:")
        );
    }
}
