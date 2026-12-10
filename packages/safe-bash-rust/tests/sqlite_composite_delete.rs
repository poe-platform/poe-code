use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    )
}

#[test]
fn sqlite_composite_delete_cascade_persists_only_matching_child_deletion() {
    let mut shell = shell();
    let result = shell.exec("sqlite3 db 'CREATE TABLE p(a,b,PRIMARY KEY(a,b)); CREATE TABLE c(x,y,FOREIGN KEY(x,y) REFERENCES p(a,b) ON DELETE CASCADE); INSERT INTO p VALUES(1,2),(1,3); INSERT INTO c VALUES(1,2),(1,3);' || exit $?\nsqlite3 db 'PRAGMA foreign_keys=ON; DELETE FROM p WHERE b=2;'\nprintf 'operation=%s\\n' \"$?\"\nsqlite3 db 'SELECT x,y FROM c;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "operation=0\n1|3\n");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn sqlite_composite_delete_actions_match_complete_non_null_keys() {
    for (action, pragma, expected, succeeds) in [
        ("CASCADE", "ON", "2|1|3\n3|2|2\n4||2\n5|1|\n6||\n", true),
        (
            "CASCADE",
            "OFF",
            "1|1|2\n2|1|3\n3|2|2\n4||2\n5|1|\n6||\n",
            true,
        ),
        (
            "SET NULL",
            "ON",
            "1||\n2|1|3\n3|2|2\n4||2\n5|1|\n6||\n",
            true,
        ),
        (
            "SET DEFAULT",
            "ON",
            "1|8|9\n2|1|3\n3|2|2\n4||2\n5|1|\n6||\n",
            true,
        ),
        (
            "RESTRICT",
            "ON",
            "1|1|2\n2|1|3\n3|2|2\n4||2\n5|1|\n6||\n",
            false,
        ),
        (
            "NO ACTION",
            "ON",
            "1|1|2\n2|1|3\n3|2|2\n4||2\n5|1|\n6||\n",
            false,
        ),
    ] {
        let mut shell = shell();
        let setup = shell.exec(&format!("sqlite3 db 'CREATE TABLE p(b,a,PRIMARY KEY(a,b)); CREATE TABLE c(y DEFAULT 9,x DEFAULT 8,FOREIGN KEY(\"x\",\"y\") REFERENCES p(\"a\",\"b\") ON DELETE {action}); INSERT INTO p VALUES(2,1),(3,1),(2,2),(9,8),(NULL,NULL); INSERT INTO c VALUES(2,1),(3,1),(2,2),(2,NULL),(NULL,1),(NULL,NULL);'")).unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let deleted = shell
            .exec(&format!(
                "sqlite3 db 'PRAGMA foreign_keys={pragma}; DELETE FROM p WHERE a=1 AND b=2;'"
            ))
            .unwrap();
        assert_eq!(deleted.exit_code == 0, succeeds, "{action}: {deleted:?}");
        if succeeds {
            assert_eq!(deleted.stderr, "");
        } else {
            assert!(deleted.stderr.contains("FOREIGN KEY constraint failed"));
        }
        let stored = shell.exec("sqlite3 db 'SELECT rowid,x,y FROM c ORDER BY rowid; SELECT count(*) FROM p WHERE a=1 AND b=2;'").unwrap();
        assert_eq!(stored.exit_code, 0, "{stored:?}");
        assert_eq!(stored.stderr, "");
        assert_eq!(
            stored.stdout,
            format!("{expected}{}\n", usize::from(!succeeds)),
            "{action}, {pragma}"
        );
    }
}
