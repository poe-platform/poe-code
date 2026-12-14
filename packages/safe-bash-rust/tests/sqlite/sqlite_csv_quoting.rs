use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_csv_quotes_apostrophes_control_bytes_and_unicode() {
    for codepoint in [39, 127, 233, 0x1f600] {
        for returning in [false, true] {
            let (mut shell, _) = Shell::with_memory_fs();
            let value = format!("a{}b", char::from_u32(codepoint).unwrap());
            let expression = format!("char(97,{codepoint},98)");
            let sql = if returning {
                format!("CREATE TABLE t(v); INSERT INTO t VALUES ({expression}) RETURNING v AS \"a'b\";")
            } else {
                format!("SELECT {expression} AS \"a'b\";")
            };
            let result = shell.exec_with_options("sqlite3 :memory:", ExecOptions {
                stdin: Some(format!(".mode csv\n.separator | !\n.headers on\n{sql}\n")),
                ..Default::default()
            }).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, format!("\"a'b\"!\"{value}\"!"));
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}
