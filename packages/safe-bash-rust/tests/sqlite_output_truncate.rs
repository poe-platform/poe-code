use safe_bash_rust::{SafeBashFs, Shell};

#[test]
fn sqlite_output_truncates_when_opened_and_appends_only_within_that_stream() {
    for (script, expected) in [
        (".output /result\n.print first\n.print second\n", "first\nsecond\n"),
        (".output /result\n.print first\n.output /result\n.print second\n", "second\n"),
        (".output /result\n", ""),
        (".once /result\n", ""),
        (".once /result\n.print first\n", "first\n"),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        fs.write_file("/result", b"old\n").unwrap();
        fs.write_file("/input", script.as_bytes()).unwrap();
        let result = shell.exec("sqlite3 :memory: < /input").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(fs.read_file("/result").unwrap(), expected.as_bytes(), "{script}");
        assert!(!result.used_typescript_bridge);
    }
}
