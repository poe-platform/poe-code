use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;

#[test]
fn sqlite_generated_columns_persist_with_optional_generated_always() {
    for definition in [
        "INT AS(qty*price) STORED",
        "INT as (qty * price) stored",
        "AS(qty*price) STORED",
        "INT GENERATED ALWAYS AS(qty*price) STORED",
        "INT GENERATED  ALWAYS\nAS\t(qty*price) STORED",
        "INT AS((qty * price)) STORED CHECK(total >= 0)",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!(
                    "sqlite3 db 'CREATE TABLE t(qty INT, price INT, total {definition});' || exit $?\n\
                     sqlite3 db 'INSERT INTO t(qty,price) VALUES(3,25);'\n\
                     printf 'operation=%s\\n' \"$?\"\n\
                     sqlite3 db 'SELECT qty,price,total FROM t;'"
                ),
                ExecOptions {
                    cwd: Some("/".into()),
                    env: BTreeMap::from([("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())]),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{definition}: {result:?}");
        assert_eq!(result.stderr, "", "{definition}");
        assert_eq!(result.stdout, "operation=0\n3|25|75\n", "{definition}");
        assert!(!result.used_typescript_bridge);

        let updated = shell
            .exec(
                "sqlite3 /db 'UPDATE t SET qty=4;' && sqlite3 /db 'SELECT qty,price,total FROM t;'",
            )
            .unwrap();
        assert_eq!(updated.exit_code, 0, "{definition}: {updated:?}");
        assert_eq!(updated.stderr, "", "{definition}");
        assert_eq!(updated.stdout, "4|25|100\n", "{definition}");

        let rejected = shell
            .exec("sqlite3 /db 'INSERT INTO t(qty,price,total) VALUES(1,2,999);'")
            .unwrap();
        assert_eq!(rejected.exit_code, 1, "{definition}: {rejected:?}");
        assert_eq!(
            rejected.stderr, "Error: in prepare, cannot INSERT into generated column \"total\"\n",
            "{definition}"
        );
        let rows = shell
            .exec("sqlite3 /db 'SELECT qty,price,total FROM t;'")
            .unwrap();
        assert_eq!(rows.exit_code, 0, "{definition}: {rows:?}");
        assert_eq!(rows.stdout, "4|25|100\n", "{definition}");
    }
}

#[test]
fn sqlite_as_in_defaults_and_checks_does_not_generate_columns() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec(
            r#"sqlite3 /db "CREATE TABLE t(qty INT, note TEXT DEFAULT ' AS(qty*2)', amount INT CHECK(CAST(amount AS INT) >= 0)); INSERT INTO t(qty,amount) VALUES(3,7);" && sqlite3 /db 'SELECT qty,note,amount FROM t;'"#,
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "3| AS(qty*2)|7\n");
}
