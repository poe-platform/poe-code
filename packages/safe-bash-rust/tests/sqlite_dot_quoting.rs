use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::stream_string_to_bytes;
#[test]
fn sqlite_dot_quoting_preserves_native_bytes_and_output_routing() {
    for (line, expected) in [
        (".print hello;\u{b}", "hello\n".as_bytes()),
        (".print a b ", "a b \n".as_bytes()),
        (".print  ", " \n".as_bytes()),
        (".print x ;", "x \n".as_bytes()),
        (".print x　  ", "x　\n".as_bytes()),
        (".print hello;", &[104, 101, 108, 108, 111, 10][..]),
        (".print hello;;", &[104, 101, 108, 108, 111, 59, 10][..]),
        (".print x;y", &[120, 59, 121, 10][..]),
        (".print;", &[10][..]),
        (
            ".print -- comment /* literal */ ;",
            &[
                45, 45, 32, 99, 111, 109, 109, 101, 110, 116, 32, 47, 42, 32, 108, 105, 116, 101,
                114, 97, 108, 32, 42, 47, 10,
            ][..],
        ),
        (
            ".print \"hello world\" 'second value' bare",
            &[
                104, 101, 108, 108, 111, 32, 119, 111, 114, 108, 100, 32, 115, 101, 99, 111, 110,
                100, 32, 118, 97, 108, 117, 101, 32, 98, 97, 114, 101, 10,
            ][..],
        ),
        (
            ".print '\\n' '\\t' '\\r' '\\x41' '\\101'",
            &[
                92, 110, 32, 92, 116, 32, 92, 114, 32, 92, 120, 52, 49, 32, 92, 49, 48, 49, 10,
            ][..],
        ),
        (
            ".print \"\\n\" \"\\t\" \"\\r\" \"\\a\" \"\\b\" \"\\v\" \"\\f\"",
            &[10, 32, 9, 32, 13, 32, 7, 32, 8, 32, 11, 32, 12, 10][..],
        ),
        (
            ".print \"\\x41\" \"\\101\" \"\\x4\" \"\\1\" \"\\777\"",
            &[65, 32, 65, 32, 4, 32, 1, 32, 255, 10][..],
        ),
        (
            ".print \"a\\\"b\" \"a\\\\b\" \"a\\zb\"",
            &[97, 34, 98, 32, 97, 92, 98, 32, 97, 122, 98, 10][..],
        ),
        (".print 'a\\'b'", &[97, 92, 32, 98, 39, 10][..]),
        (".print \"a\"b", &[97, 32, 98, 10][..]),
        (
            ".print \"unterminated",
            &[
                117, 110, 116, 101, 114, 109, 105, 110, 97, 116, 101, 100, 10,
            ][..],
        ),
        (".print \"\" ''", &[32, 10][..]),
        (
            ".print café 世界",
            &[99, 97, 102, 195, 169, 32, 228, 184, 150, 231, 149, 140, 10][..],
        ),
        (
            ".print \"\\xC3\\xA9\" \"\\x00tail\" after",
            &[195, 169, 32, 32, 97, 102, 116, 101, 114, 10][..],
        ),
        (".print \\n \\t", &[92, 110, 32, 92, 116, 10][..]),
    ] {
        for output in ["", ".once /result\n", ".output /result\n"] {
            let (mut shell, fs) = Shell::with_memory_fs();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input.sql",
                format!("{output}{line}\n").as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            let result = shell.exec("sqlite3 :memory: < /input.sql").unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stderr, "");
            if output.is_empty() {
                assert_eq!(stream_string_to_bytes(&result.stdout), expected, "{line}");
            } else {
                assert_eq!(result.stdout, "");
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/result", &Default::default()))
                        .unwrap(),
                    expected,
                    "{line}"
                );
            }
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn sqlite_dot_quotes_do_not_consume_following_sql_or_strip_comment_text() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/input.sql", b".print \"a\\\"b\"\nSELECT 1;\n.print -- comment /* literal */ ;\nSELECT 2;\n.mode csv;\n.headers on;\nSELECT 3 AS a;\n", &Default::default()))
    .unwrap();
    let result = shell.exec("sqlite3 :memory: < /input.sql").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        result.stdout,
        "a\"b\n1\n-- comment /* literal */\n2\na\r\n3\r\n"
    );
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}
