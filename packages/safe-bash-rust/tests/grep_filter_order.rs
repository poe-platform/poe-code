use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn grep_first_filter_sets_default_and_last_matching_filter_wins() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("mkdir -p tree/nest").unwrap().exit_code, 0);
    for path in [b"/tree/a.txt".as_slice(), b"/tree/z.log", b"/tree/nest/x"] {
        run_fuse_future(write_fuse_file(&*fs, path, b"hit\n", &Default::default())).unwrap();
    }
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/excludes",
        b"*.txt\n",
        &Default::default(),
    ))
    .unwrap();

    // Recorded GNU grep results, compared as line sets because directory order varies.
    for (filters, expected) in [
        (
            "--exclude='*.txt' --include='a*'",
            "tree/nest/x:hit\ntree/a.txt:hit\ntree/z.log:hit\n",
        ),
        ("--include='a*' --exclude='*.txt'", ""),
        ("--include='*.txt' --exclude='z*'", "tree/a.txt:hit\n"),
        (
            "--exclude='*.txt' --include='a*' --exclude='a*'",
            "tree/nest/x:hit\ntree/z.log:hit\n",
        ),
        (
            "--include='a*' --exclude='*.txt' --include='a*'",
            "tree/a.txt:hit\n",
        ),
        (
            "--exclude-from=excludes --include='a*'",
            "tree/nest/x:hit\ntree/a.txt:hit\ntree/z.log:hit\n",
        ),
        ("--include='a*' --exclude-from=excludes", ""),
        ("--exclude='*.txt'", "tree/nest/x:hit\ntree/z.log:hit\n"),
        ("--include='a*'", "tree/a.txt:hit\n"),
        ("", "tree/nest/x:hit\ntree/a.txt:hit\ntree/z.log:hit\n"),
    ] {
        let script = format!("grep -r {filters} hit tree");
        let result = shell.exec(&script).unwrap();
        assert_eq!(
            result.exit_code,
            i32::from(expected.is_empty()),
            "{script}: {result:?}"
        );
        let mut actual = result.stdout.split_inclusive('\n').collect::<Vec<_>>();
        let mut expected = expected.split_inclusive('\n').collect::<Vec<_>>();
        actual.sort_unstable();
        expected.sort_unstable();
        assert_eq!(actual, expected, "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert!(!result.used_typescript_bridge, "{script}");
    }
}
