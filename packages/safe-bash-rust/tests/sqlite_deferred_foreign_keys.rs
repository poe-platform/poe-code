use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::collections::BTreeMap;
use std::sync::Arc;

#[test]
fn sqlite_deferred_foreign_keys_allow_child_before_parent() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec_with_options(
        "sqlite3 :memory: <<'INPUT'\nPRAGMA foreign_keys=ON; CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c(id REFERENCES p(id) DEFERRABLE INITIALLY DEFERRED); BEGIN; INSERT INTO c VALUES(7); INSERT INTO p VALUES(7); COMMIT; SELECT id FROM c;\nINPUT",
        ExecOptions {
            cwd: Some("/".into()),
            env: BTreeMap::from([("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())]),
            ..Default::default()
        },
    ).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "7\n");
    assert_eq!(result.stderr, "");
}

#[test]
fn sqlite_deferred_foreign_keys_check_transaction_boundaries() {
    for (clause, statements, succeeds) in [
        (
            "DEFERRABLE INITIALLY DEFERRED",
            "BEGIN; INSERT INTO c VALUES(7); COMMIT;",
            false,
        ),
        (
            "DEFERRABLE INITIALLY DEFERRED",
            "INSERT INTO c VALUES(7);",
            false,
        ),
        (
            "DEFERRABLE INITIALLY IMMEDIATE",
            "BEGIN; INSERT INTO c VALUES(7); INSERT INTO p VALUES(7); COMMIT;",
            false,
        ),
        (
            "NOT DEFERRABLE INITIALLY DEFERRED",
            "BEGIN; INSERT INTO c VALUES(7); INSERT INTO p VALUES(7); COMMIT;",
            false,
        ),
        (
            "DEFERRABLE INITIALLY DEFERRED",
            "BEGIN; INSERT INTO c VALUES(7); ROLLBACK;",
            true,
        ),
        (
            "DEFERRABLE INITIALLY DEFERRED",
            "BEGIN; INSERT INTO c VALUES(NULL); COMMIT;",
            true,
        ),
        (
            "DEFERRABLE INITIALLY DEFERRED",
            "BEGIN; INSERT INTO c VALUES(7); DELETE FROM c; END;",
            true,
        ),
        (
            "DEFERRABLE INITIALLY DEFERRED",
            "SAVEPOINT outer; INSERT INTO c VALUES(7); INSERT INTO p VALUES(7); RELEASE outer;",
            true,
        ),
        (
            "DEFERRABLE INITIALLY DEFERRED",
            "SAVEPOINT outer; INSERT INTO c VALUES(7); RELEASE outer;",
            false,
        ),
        (
            "DEFERRABLE INITIALLY DEFERRED",
            "BEGIN; SAVEPOINT inner; INSERT INTO c VALUES(7); RELEASE inner; INSERT INTO p VALUES(7); END TRANSACTION;",
            true,
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!(
            "sqlite3 :memory: <<'SQL'\nPRAGMA foreign_keys=ON; CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c(id, FOREIGN KEY(id) REFERENCES p(id) {clause}); {statements}\nSQL"
        )).unwrap();
        assert_eq!(
            result.exit_code,
            i32::from(!succeeds),
            "{clause}: {statements}: {}",
            result.stderr
        );
        assert_eq!(
            result.stderr,
            if succeeds {
                ""
            } else {
                "Runtime error near line 1: FOREIGN KEY constraint failed (19)\n"
            }
        );
    }
}

#[test]
fn sqlite_deferred_foreign_keys_survive_database_reopening() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /deferred.db 'CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c(id REFERENCES p(id) DEFERRABLE INITIALLY DEFERRED);'").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let result = shell.exec("sqlite3 /deferred.db 'PRAGMA foreign_keys=ON; BEGIN; INSERT INTO c VALUES(7); INSERT INTO p VALUES(7); COMMIT; SELECT id FROM c;'").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "7\n");
}

#[test]
fn sqlite_failed_deferred_commit_does_not_persist_invalid_rows() {
    let (mut shell, _) = Shell::with_memory_fs();
    assert_eq!(shell.exec("sqlite3 /invalid.db 'CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c(id REFERENCES p(id) DEFERRABLE INITIALLY DEFERRED);'").unwrap().exit_code, 0);
    let result = shell
        .exec(
            "sqlite3 /invalid.db 'PRAGMA foreign_keys=ON; BEGIN; INSERT INTO c VALUES(7); COMMIT;'",
        )
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stderr, "Error: FOREIGN KEY constraint failed\n");
    let result = shell
        .exec("sqlite3 /invalid.db 'SELECT count(*) FROM c;'")
        .unwrap();
    assert_eq!(result.stdout, "0\n");
}

#[test]
fn sqlite_deferred_parent_delete_can_be_repaired_before_commit() {
    for (action, succeeds) in [("NO ACTION", true), ("RESTRICT", false)] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 :memory: <<'SQL'\nPRAGMA foreign_keys=ON; CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c(id REFERENCES p(id) ON DELETE {action} DEFERRABLE INITIALLY DEFERRED); INSERT INTO p VALUES(7); INSERT INTO c VALUES(7); BEGIN; DELETE FROM p; INSERT INTO p VALUES(7); COMMIT; SELECT id FROM c;\nSQL")).unwrap();
        assert_eq!(
            result.exit_code,
            i32::from(!succeeds),
            "{action}: {}",
            result.stderr
        );
        if succeeds {
            assert_eq!(result.stdout, "7\n");
        }
    }
}

#[test]
fn sqlite_uncommitted_deferred_rows_are_rolled_back_on_close() {
    for begin in ["BEGIN", "SAVEPOINT outer"] {
        let (mut shell, _) = Shell::with_memory_fs();
        assert_eq!(shell.exec("sqlite3 /uncommitted.db 'CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c(id REFERENCES p(id) DEFERRABLE INITIALLY DEFERRED);'").unwrap().exit_code, 0);
        let result = shell.exec(&format!("sqlite3 /uncommitted.db 'PRAGMA foreign_keys=ON; {begin}; INSERT INTO c VALUES(7);'")).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let result = shell
            .exec("sqlite3 /uncommitted.db 'SELECT count(*) FROM c;'")
            .unwrap();
        assert_eq!(result.stdout, "0\n", "{begin}");
    }
}

#[test]
fn sqlite_releasing_outer_savepoint_checks_deferred_constraints_with_nested_savepoints() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 :memory: 'PRAGMA foreign_keys=ON; CREATE TABLE p(id PRIMARY KEY); CREATE TABLE c(id REFERENCES p(id) DEFERRABLE INITIALLY DEFERRED); SAVEPOINT outer; SAVEPOINT inner; INSERT INTO c VALUES(7); RELEASE outer;'").unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stderr, "Error: FOREIGN KEY constraint failed\n");
}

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
fn sqlite_deferred_foreign_key_allows_child_before_parent() {
    let mut shell = shell();
    let result = shell
        .exec_with_options(
            "sqlite3 :memory: <<'INPUT'\nPRAGMA foreign_keys=ON; CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c(id REFERENCES p(id) DEFERRABLE INITIALLY DEFERRED); BEGIN; INSERT INTO c VALUES(7); INSERT INTO p VALUES(7); COMMIT; SELECT id FROM c;\nINPUT",
            ExecOptions::default(),
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "7\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
// Stdin batches follow SQLite 3.51: skip the failed line, then resume on the next.
fn sqlite_deferred_foreign_key_checks_transaction_boundaries() {
    for (sql, stdout, failed) in [
        (
            "BEGIN; INSERT INTO c VALUES(7); COMMIT; SELECT id FROM c;",
            "",
            true,
        ),
        (
            "BEGIN; INSERT INTO c VALUES(7); COMMIT;\nINSERT INTO p VALUES(7); COMMIT; SELECT id FROM c;",
            "7\n",
            true,
        ),
        (
            "BEGIN; INSERT INTO c VALUES(7); COMMIT;\nROLLBACK; SELECT count(*) FROM c;",
            "0\n",
            true,
        ),
        (
            "BEGIN; INSERT INTO c VALUES(7); ROLLBACK; SELECT count(*) FROM c;",
            "0\n",
            false,
        ),
        (
            "BEGIN; INSERT INTO c VALUES(NULL); COMMIT; SELECT count(*) FROM c;",
            "1\n",
            false,
        ),
        (
            "BEGIN; INSERT INTO c VALUES(7); INSERT INTO p VALUES(7); END TRANSACTION; SELECT id FROM c;",
            "7\n",
            false,
        ),
        (
            "BEGIN; WITH v AS (SELECT 7 AS id) INSERT INTO c SELECT id FROM v; INSERT INTO p VALUES(7); COMMIT; SELECT id FROM c;",
            "7\n",
            false,
        ),
        (
            "BEGIN; INSERT INTO p VALUES(7); INSERT INTO c VALUES(7); UPDATE c SET id=8; COMMIT;",
            "",
            true,
        ),
        (
            "BEGIN; INSERT INTO p VALUES(7); INSERT INTO c VALUES(7); DELETE FROM p; COMMIT;",
            "",
            true,
        ),
        (
            "BEGIN; INSERT INTO p VALUES(7); INSERT INTO c VALUES(7); DELETE FROM p; INSERT INTO p VALUES(7); COMMIT; SELECT id FROM c;",
            "7\n",
            false,
        ),
        (
            "BEGIN; SAVEPOINT inner; INSERT INTO c VALUES(7); RELEASE inner; INSERT INTO p VALUES(7); COMMIT; SELECT id FROM c;",
            "7\n",
            false,
        ),
        (
            "SAVEPOINT outer; INSERT INTO c VALUES(7); RELEASE outer;\nINSERT INTO p VALUES(7); RELEASE outer; SELECT id FROM c;",
            "7\n",
            true,
        ),
        (
            "SAVEPOINT outer; INSERT INTO c VALUES(7); ROLLBACK TO outer; RELEASE outer; SELECT count(*) FROM c;",
            "0\n",
            false,
        ),
        (
            "BEGIN; INSERT INTO c VALUES(7); PRAGMA foreign_keys=OFF; COMMIT;",
            "",
            true,
        ),
    ] {
        let result = shell().exec_with_options(
            "sqlite3 :memory:",
            ExecOptions {
                stdin: Some(format!("PRAGMA foreign_keys=ON; CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c(id REFERENCES p(id) DEFERRABLE INITIALLY DEFERRED); {sql}")),
                ..Default::default()
            },
        ).unwrap();
        assert_eq!(result.exit_code, i32::from(failed), "{sql}: {result:?}");
        assert_eq!(result.stdout, stdout, "{sql}: {result:?}");
        assert_eq!(
            result.stderr,
            if failed {
                "Runtime error near line 1: FOREIGN KEY constraint failed (19)\n"
            } else {
                ""
            },
            "{sql}"
        );
    }
}

#[test]
fn sqlite_deferred_foreign_key_does_not_defer_restrict_action() {
    let result = shell().exec_with_options(
        "sqlite3 :memory:",
        ExecOptions {
            stdin: Some("PRAGMA foreign_keys=ON; CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c(id REFERENCES p(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED); BEGIN; INSERT INTO p VALUES(7); INSERT INTO c VALUES(7); DELETE FROM p; INSERT INTO p VALUES(7); COMMIT;".into()),
            ..Default::default()
        },
    ).unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(
        result.stderr,
        "Runtime error near line 1: FOREIGN KEY constraint failed (19)\n"
    );
}

#[test]
fn sqlite_foreign_key_deferral_is_explicit_and_transaction_scoped() {
    for (clause, begin) in [
        ("", "BEGIN;"),
        ("DEFERRABLE", "BEGIN;"),
        ("DEFERRABLE INITIALLY IMMEDIATE", "BEGIN;"),
        ("NOT DEFERRABLE INITIALLY DEFERRED", "BEGIN;"),
        ("DEFERRABLE INITIALLY DEFERRED", ""),
    ] {
        let result = shell().exec_with_options(
            "sqlite3 :memory:",
            ExecOptions {
                stdin: Some(format!("PRAGMA foreign_keys=ON; CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c(id REFERENCES p(id) {clause}); {begin} INSERT INTO c VALUES(7);")),
                ..Default::default()
            },
        ).unwrap();
        assert_eq!(result.exit_code, 1, "{clause}, {begin}: {result:?}");
        assert_eq!(
            result.stderr,
            "Runtime error near line 1: FOREIGN KEY constraint failed (19)\n"
        );
    }
}

#[test]
fn sqlite_deferred_foreign_keys_survive_reopen_and_never_persist_uncommitted_rows() {
    for ending in ["COMMIT;", "", "ROLLBACK;"] {
        let mut shell = shell();
        let setup = shell.exec("sqlite3 /test.db 'CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c(id, FOREIGN KEY(id) REFERENCES p(id) DEFERRABLE INITIALLY DEFERRED);'").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec_with_options(
                "sqlite3 /test.db",
                ExecOptions {
                    stdin: Some(format!(
                        "PRAGMA foreign_keys=ON; BEGIN; INSERT INTO c VALUES(7); {ending}"
                    )),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            result.exit_code,
            i32::from(ending == "COMMIT;"),
            "{ending}: {result:?}"
        );
        let persisted = shell
            .exec("sqlite3 /test.db 'SELECT count(*) FROM c;'")
            .unwrap();
        assert_eq!(persisted.exit_code, 0, "{persisted:?}");
        assert_eq!(persisted.stdout, "0\n", "{ending}");
        let committed = shell.exec_with_options(
            "sqlite3 /test.db",
            ExecOptions {
                stdin: Some("PRAGMA foreign_keys=ON; BEGIN; INSERT INTO c VALUES(7); INSERT INTO p VALUES(7); COMMIT;".into()),
                ..Default::default()
            },
        ).unwrap();
        assert_eq!(committed.exit_code, 0, "{committed:?}");
        let reopened = shell.exec("sqlite3 /test.db 'SELECT id FROM c;'").unwrap();
        assert_eq!(reopened.stdout, "7\n");
    }
}

#[test]
fn sqlite_pragma_defers_immediate_foreign_keys_until_transaction_ends() {
    for (transaction, succeeds, count) in [
        (
            "BEGIN; INSERT INTO c VALUES(3); INSERT INTO p VALUES(3); COMMIT;",
            true,
            1,
        ),
        (
            "SAVEPOINT outer; INSERT INTO c VALUES(3); INSERT INTO p VALUES(3); RELEASE outer;",
            true,
            1,
        ),
        ("BEGIN; INSERT INTO c VALUES(3); COMMIT;", false, 0),
        (
            "SAVEPOINT outer; INSERT INTO c VALUES(3); RELEASE outer;",
            false,
            0,
        ),
        ("INSERT INTO c VALUES(3);", false, 0),
        ("BEGIN; INSERT INTO c VALUES(3); ROLLBACK;", true, 0),
    ] {
        let mut shell = shell();
        let setup = shell.exec("sqlite3 /pragma.db 'CREATE TABLE p(k INTEGER PRIMARY KEY); CREATE TABLE c(v INT REFERENCES p(k));'").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell.exec(&format!("sqlite3 /pragma.db 'PRAGMA foreign_keys=ON; PRAGMA defer_foreign_keys=ON; {transaction}'")).unwrap();
        assert_eq!(
            result.exit_code,
            i32::from(!succeeds),
            "{transaction}: {result:?}"
        );
        let stored = shell
            .exec("sqlite3 /pragma.db 'SELECT count(*) FROM c;'")
            .unwrap();
        assert_eq!(stored.stdout, format!("{count}\n"), "{transaction}");
        if count == 1 {
            assert_eq!(
                shell
                    .exec("sqlite3 /pragma.db 'SELECT v FROM c;'")
                    .unwrap()
                    .stdout,
                "3\n"
            );
        }
    }
}

#[test]
fn sqlite_pragma_deferral_resets_at_transaction_end() {
    for end in ["COMMIT", "ROLLBACK", "RELEASE outer"] {
        let begin = if end == "RELEASE outer" {
            "SAVEPOINT outer"
        } else {
            "BEGIN"
        };
        let result = shell().exec(&format!("sqlite3 :memory: 'PRAGMA defer_foreign_keys; PRAGMA defer_foreign_keys=ON; {begin}; PRAGMA defer_foreign_keys; {end}; PRAGMA defer_foreign_keys;'")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "0\n1\n0\n", "{end}");
    }
}

#[test]
fn sqlite_pragma_defers_parent_delete_even_with_restrict() {
    for action in ["NO ACTION", "RESTRICT"] {
        let mut shell = shell();
        let setup = shell.exec(&format!("sqlite3 /delete.db 'CREATE TABLE p(k PRIMARY KEY); CREATE TABLE c(v REFERENCES p(k) ON DELETE {action}); INSERT INTO p VALUES(3); INSERT INTO c VALUES(3);'")).unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell.exec("sqlite3 /delete.db 'PRAGMA foreign_keys=ON; PRAGMA defer_foreign_keys=ON; BEGIN; DELETE FROM p; INSERT INTO p VALUES(3); COMMIT;'").unwrap();
        assert_eq!(result.exit_code, 0, "{action}: {result:?}");
        assert_eq!(
            shell
                .exec("sqlite3 /delete.db 'SELECT v FROM c; SELECT k FROM p;'")
                .unwrap()
                .stdout,
            "3\n3\n"
        );
    }
}

#[test]
fn sqlite_deferred_boundary_errors_skip_only_the_failed_stdin_batch() {
    for (begin, end) in [
        ("BEGIN", "COMMIT"),
        ("BEGIN", "END"),
        ("BEGIN", "END TRANSACTION"),
        ("SAVEPOINT outer", "RELEASE outer"),
        ("SAVEPOINT outer", "RELEASE SAVEPOINT outer"),
    ] {
        for (separator, stdout) in [(" ", ""), ("\n", "7\n")] {
            let result = shell().exec_with_options(
                "sqlite3 :memory:",
                ExecOptions {
                    stdin: Some(format!("PRAGMA foreign_keys=ON; CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c(id REFERENCES p(id) DEFERRABLE INITIALLY DEFERRED);\n{begin}; INSERT INTO c VALUES(7); {end};{separator}SELECT id FROM c;")),
                    ..Default::default()
                },
            ).unwrap();
            assert_eq!(result.exit_code, 1, "{begin}; {end}: {result:?}");
            assert_eq!(result.stdout, stdout, "{begin}; {end}: {result:?}");
            assert_eq!(
                result.stderr,
                "Runtime error near line 2: FOREIGN KEY constraint failed (19)\n"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn sqlite_deferred_boundary_failure_preserves_transaction_and_nested_savepoints() {
    for (begin, end) in [
        ("BEGIN", "COMMIT"),
        ("BEGIN", "END"),
        ("SAVEPOINT outer", "RELEASE outer"),
    ] {
        for repair in [
            "INSERT INTO p VALUES(7);",
            "ROLLBACK TO inner; INSERT INTO p VALUES(7); INSERT INTO c VALUES(7);",
        ] {
            let mut shell = shell();
            let result = shell.exec_with_options(
                "sqlite3 /repair.db",
                ExecOptions {
                    stdin: Some(format!("PRAGMA foreign_keys=ON; CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c(id REFERENCES p(id) DEFERRABLE INITIALLY DEFERRED); {begin}; SAVEPOINT inner; INSERT INTO c VALUES(7); {end}; DELETE FROM c;\nSELECT id FROM c; {repair} RELEASE inner; {end}; SELECT id FROM c;")),
                    ..Default::default()
                },
            ).unwrap();
            assert_eq!(result.exit_code, 1, "{end}; {repair}: {result:?}");
            assert_eq!(result.stdout, "7\n7\n", "{end}; {repair}: {result:?}");
            assert_eq!(
                result.stderr,
                "Runtime error near line 1: FOREIGN KEY constraint failed (19)\n"
            );
            let saved = shell
                .exec("sqlite3 /repair.db 'SELECT id FROM p; SELECT id FROM c;'")
                .unwrap();
            assert_eq!(saved.exit_code, 0, "{saved:?}");
            assert_eq!(saved.stderr, "");
            assert_eq!(saved.stdout, "7\n7\n", "{end}; {repair}");
        }
    }
}

#[test]
fn sqlite_deferred_boundary_failure_stops_bail_and_argument_input() {
    for (begin, end) in [
        ("BEGIN", "COMMIT"),
        ("BEGIN", "END"),
        ("SAVEPOINT outer", "RELEASE outer"),
    ] {
        let sql = format!(
            "PRAGMA foreign_keys=ON; CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c(id REFERENCES p(id) DEFERRABLE INITIALLY DEFERRED); {begin}; INSERT INTO c VALUES(7); {end}; SELECT id FROM c;\nINSERT INTO p VALUES(7); {end}; SELECT id FROM c;"
        );
        for (command, stdin, stderr) in [
            (
                "sqlite3 -bail /bail.db".into(),
                sql.clone(),
                "Runtime error near line 1: FOREIGN KEY constraint failed (19)\n",
            ),
            (
                "sqlite3 /bail.db".into(),
                format!(".bail on\n{sql}"),
                "Runtime error near line 2: FOREIGN KEY constraint failed (19)\n",
            ),
            (
                format!("sqlite3 /bail.db '{sql}'"),
                String::new(),
                "Error: FOREIGN KEY constraint failed\n",
            ),
        ] {
            let mut shell = shell();
            let result = shell
                .exec_with_options(
                    &command,
                    ExecOptions {
                        stdin: Some(stdin),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 1, "{command}: {result:?}");
            assert_eq!(result.stdout, "", "{command}: {result:?}");
            assert_eq!(result.stderr, stderr, "{command}");
            let saved = shell
                .exec("sqlite3 /bail.db 'SELECT count(*) FROM c;'")
                .unwrap();
            assert_eq!(saved.exit_code, 0, "{saved:?}");
            assert_eq!(saved.stdout, "0\n", "{command}");
        }
    }
}
