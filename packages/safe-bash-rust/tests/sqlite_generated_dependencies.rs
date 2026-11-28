use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;

#[test]
fn generated_dependencies_persist_independent_of_column_order() {
    for definitions in [
        "x INT, a INT GENERATED ALWAYS AS(b*2) STORED, b INT GENERATED ALWAYS AS(x+1) STORED",
        "x INT, b INT GENERATED ALWAYS AS(x+1) STORED, a INT GENERATED ALWAYS AS(b*2) STORED",
        "a INT GENERATED ALWAYS AS(b*2) STORED, b INT GENERATED ALWAYS AS(x+1) STORED, x INT",
        "b INT GENERATED ALWAYS AS(x+1) STORED, x INT, a INT GENERATED ALWAYS AS(b*2) STORED",
        "x INT, a INT GENERATED ALWAYS AS(x+1) STORED, b INT GENERATED ALWAYS AS(a*2) STORED",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell
            .exec_with_options(
                &format!("sqlite3 /test.db 'CREATE TABLE t({definitions});'"),
                ExecOptions {
                    cwd: Some("/".into()),
                    env: BTreeMap::from([
                        ("LC_ALL".into(), "C".into()),
                        ("TZ".into(), "UTC".into()),
                    ]),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{definitions}: {setup:?}");
        let insert = shell
            .exec("sqlite3 /test.db 'INSERT INTO t(x) VALUES(4);'")
            .unwrap();
        assert_eq!(insert.exit_code, 0, "{definitions}: {insert:?}");
        assert!(insert.stderr.is_empty(), "{insert:?}");
        let rows = shell
            .exec("sqlite3 /test.db 'SELECT x,a,b FROM t;'")
            .unwrap();
        assert_eq!(rows.exit_code, 0, "{definitions}: {rows:?}");
        let expected = if definitions.contains("b INT GENERATED ALWAYS AS(a*2)") {
            "4|5|10\n"
        } else {
            "4|10|5\n"
        };
        assert_eq!(rows.stdout, expected, "{definitions}");
    }
}

#[test]
fn generated_dependency_chains_recompute_on_every_write_after_reopen() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec("sqlite3 /test.db 'CREATE TABLE t(x INT PRIMARY KEY, a INT GENERATED ALWAYS AS(b+c) STORED, b INT GENERATED ALWAYS AS(c*2) STORED, c INT GENERATED ALWAYS AS(x+1) STORED);'").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    for (statement, expected) in [
        ("INSERT INTO t(x) VALUES(4),(9)", "4|15|10|5\n9|30|20|10\n"),
        ("UPDATE t SET x=5 WHERE x=4", "5|18|12|6\n9|30|20|10\n"),
        (
            "INSERT INTO t(x) VALUES(5) ON CONFLICT(x) DO UPDATE SET x=6",
            "6|21|14|7\n9|30|20|10\n",
        ),
        (
            "INSERT INTO t(x) SELECT 12",
            "6|21|14|7\n9|30|20|10\n12|39|26|13\n",
        ),
    ] {
        let write = shell
            .exec(&format!("sqlite3 /test.db '{statement};'"))
            .unwrap();
        assert_eq!(write.exit_code, 0, "{statement}: {write:?}");
        assert!(write.stderr.is_empty(), "{statement}: {write:?}");
        let rows = shell
            .exec("sqlite3 /test.db 'SELECT x,a,b,c FROM t ORDER BY x;'")
            .unwrap();
        assert_eq!(rows.exit_code, 0, "{rows:?}");
        assert_eq!(rows.stdout, expected, "{statement}");
    }
}

#[test]
fn generated_dependencies_ignore_literals_and_function_names() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec(r#"sqlite3 /test.db "CREATE TABLE t(x INT, a INT GENERATED ALWAYS AS(abs(B)) STORED, b INT GENERATED ALWAYS AS(x+1) STORED, abs INT GENERATED ALWAYS AS(a+1) STORED, label TEXT GENERATED ALWAYS AS('label a b abs')); INSERT INTO t(x) VALUES(4);"
        sqlite3 /test.db 'SELECT x,a,b,abs,label FROM t;'"#).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(result.stderr.is_empty(), "{result:?}");
    assert_eq!(result.stdout, "4|5|5|6|label a b abs\n");
}

#[test]
fn generated_dependency_cycles_fail_without_persisting_rows() {
    for definitions in [
        "x INT, a INT GENERATED ALWAYS AS(a+1) STORED",
        "x INT, a INT GENERATED ALWAYS AS(b+1) STORED, b INT GENERATED ALWAYS AS(a+1) STORED",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell
            .exec(&format!(
                "sqlite3 /test.db 'CREATE TABLE t({definitions});'"
            ))
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let insert = shell
            .exec("sqlite3 /test.db 'INSERT INTO t(x) VALUES(4);'")
            .unwrap();
        assert_eq!(insert.exit_code, 1, "{definitions}: {insert:?}");
        assert!(
            insert.stderr.contains("generated column loop"),
            "{insert:?}"
        );
        let rows = shell.exec("sqlite3 /test.db 'SELECT x FROM t;'").unwrap();
        assert_eq!(rows.exit_code, 0, "{rows:?}");
        assert!(rows.stdout.is_empty(), "{rows:?}");
    }
}
