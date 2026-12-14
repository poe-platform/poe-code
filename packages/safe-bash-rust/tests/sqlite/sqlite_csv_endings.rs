use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn sqlite_csv_record_endings_do_not_change_field_bytes_or_dot_output() {
    for (flags, setup, ending) in [
        ("", ".mode csv\n", "\r\n"),
        ("-csv", "", "\n"),
        ("-csv", ".mode csv\n", "\r\n"),
    ] {
        for output in ["", ".once /result.csv\n", ".output /result.csv\n"] {
            for sql in [
                "SELECT 'a'||char(10)||'b'||char(13)||char(10)||'\"c' AS value;",
                "CREATE TABLE t(x); INSERT INTO t VALUES('a'||char(10)||'b'||char(13)||char(10)||'\"c') RETURNING x;",
            ] {
                let (mut shell, fs) = Shell::with_memory_fs();
                let script = format!("{setup}{output}{sql}\n.output stdout\n.print done\n");
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/input.sql",
                    script.as_bytes(),
                    &Default::default(),
                ))
                .unwrap();
                let result = shell
                    .exec(&format!("sqlite3 {flags} :memory: < /input.sql"))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
                assert_eq!(result.stderr, "");
                let csv = format!("\"a\nb\r\n\"\"c\"{ending}");
                if output.is_empty() {
                    assert_eq!(
                        result.stdout,
                        format!("{csv}done\n"),
                        "{flags} {setup:?} {sql}"
                    );
                } else {
                    assert_eq!(result.stdout, "done\n");
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            &fs.fuse(),
                            b"/result.csv",
                            &Default::default()
                        ))
                        .unwrap(),
                        csv.as_bytes(),
                        "{flags} {setup:?} {output:?} {sql}"
                    );
                }
                assert!(!result.used_typescript_bridge);
            }
        }
    }
}
