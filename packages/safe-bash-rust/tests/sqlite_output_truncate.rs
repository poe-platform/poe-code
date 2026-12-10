use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn sqlite_output_truncates_when_opened_and_appends_only_within_that_stream() {
    for (script, expected) in [
        (
            ".output /result\n.print first\n.print second\n",
            "first\nsecond\n",
        ),
        (
            ".output /result\n.print first\n.output /result\n.print second\n",
            "second\n",
        ),
        (".output /result\n", ""),
        (".once /result\n", ""),
        (".once /result\n.print first\n", "first\n"),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/result",
            b"old\n",
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input",
            script.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("sqlite3 :memory: < /input").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/result", &Default::default())).unwrap(),
            expected.as_bytes(),
            "{script}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
