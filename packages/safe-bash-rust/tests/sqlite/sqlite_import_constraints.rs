use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn sqlite_import_enforces_constraints_and_preserves_later_valid_rows() {
    for (name, fixture, input) in [
        (
            "initial-unique",
            &include_bytes!("../fixtures/sqlite-import-initial-unique.db")[..],
            "A,900\nB,50\n",
        ),
        (
            "initial-index",
            &include_bytes!("../fixtures/sqlite-import-initial-index.db")[..],
            "A,900\nB,50\n",
        ),
        (
            "initial-check",
            &include_bytes!("../fixtures/sqlite-import-initial-check.db")[..],
            "BAD,900\nB,50\n",
        ),
        (
            "initial-strict",
            &include_bytes!("../fixtures/sqlite-import-initial-strict.db")[..],
            "BAD,nope\nB,50\n",
        ),
        (
            "initial-fk",
            &include_bytes!("../fixtures/sqlite-import-initial-fk.db")[..],
            "BAD,900\nB,50\n",
        ),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/ledger.db",
            fixture,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/entries.csv",
            input.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("sqlite3 /ledger.db <<'SQL'\nPRAGMA foreign_keys=ON;\n.import --csv /entries.csv postings\nSELECT code,amount FROM postings NOT INDEXED ORDER BY rowid;\nSQL").unwrap();
        assert_eq!(result.exit_code, 0, "{name}: {result:?}");
        assert_eq!(result.stdout, "A|25\nB|50\n", "{name}");
        assert!(!result.used_typescript_bridge);
        let reopened = shell.exec("sqlite3 -json /ledger.db 'SELECT code,amount FROM postings NOT INDEXED ORDER BY rowid;'").unwrap();
        assert_eq!(reopened.exit_code, 0, "{name}: {reopened:?}");
        assert_eq!(
            reopened.stdout, "[{\"code\":\"A\",\"amount\":25},\n{\"code\":\"B\",\"amount\":50}]\n",
            "{name}"
        );
    }
}

#[test]
fn sqlite_import_preserves_text_and_applies_column_conflict_policy() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let setup = shell.exec("sqlite3 /ledger.db \"CREATE TABLE postings(code TEXT UNIQUE ON CONFLICT IGNORE, amount TEXT); INSERT INTO postings VALUES('A','old');\"").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/entries.csv",
        b"A,001\nB,\"line one\nline two's\"\nC,NULL\nD,001\n",
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("sqlite3 /ledger.db '.import --csv /entries.csv postings'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let result = shell.exec("sqlite3 /ledger.db 'SELECT code,typeof(amount),hex(amount) FROM postings ORDER BY code; PRAGMA integrity_check;'").unwrap();
    assert_eq!(
        result.stdout,
        "A|text|6F6C64\nB|text|6C696E65206F6E650A6C696E652074776F2773\nC|text|4E554C4C\nD|text|303031\nok\n"
    );
}

fn check_import(fixture: &[u8], input: &str, pragmas: &str, expected: &str, error: &str) {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/ledger.db",
        fixture,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/entries.csv",
        input.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let imported = shell
        .exec(&format!(
            "sqlite3 /ledger.db <<'SQL'\n{pragmas}\n.import --csv /entries.csv postings\nSQL"
        ))
        .unwrap();
    assert!(!imported.used_typescript_bridge);
    assert_eq!(imported.exit_code, 0, "{imported:?}");
    assert_eq!(imported.stdout, "");

    let reopened = shell
        .exec("sqlite3 -json /ledger.db 'SELECT * FROM postings NOT INDEXED ORDER BY rowid;'")
        .unwrap();
    assert_eq!(reopened.exit_code, 0, "{reopened:?}");
    assert_eq!(reopened.stdout, expected);
    if error.is_empty() {
        assert_eq!(imported.stderr, "");
    } else {
        assert!(imported.stderr.contains(error), "{imported:?}");
    }
}

#[test]
fn sqlite_import_rejects_unique_conflicts_and_continues() {
    for fixture in [
        include_bytes!("../fixtures/sqlite-import-unique.db"),
        include_bytes!("../fixtures/sqlite-import-index.db"),
    ] {
        check_import(
            fixture,
            "A,900\nB,50\n",
            "",
            "[{\"code\":\"A\",\"amount\":25},\n{\"code\":\"B\",\"amount\":50}]\n",
            "UNIQUE constraint failed",
        );
    }
}

#[test]
fn sqlite_import_checks_rows_and_continues() {
    check_import(
        include_bytes!("../fixtures/sqlite-import-check.db"),
        "A,-1\nB,50\n",
        "",
        "[{\"code\":\"B\",\"amount\":50}]\n",
        "CHECK constraint failed",
    );
    check_import(
        include_bytes!("../fixtures/sqlite-import-fk.db"),
        "A,900\nB,50\n",
        "PRAGMA foreign_keys=ON;",
        "[{\"code\":\"B\",\"amount\":50}]\n",
        "FOREIGN KEY constraint failed",
    );
    check_import(
        include_bytes!("../fixtures/sqlite-import-strict.db"),
        "A,invalid\nB,50\n",
        "",
        "[{\"code\":\"B\",\"amount\":50}]\n",
        "cannot store TEXT value",
    );
    check_import(
        include_bytes!("../fixtures/sqlite-import-not-null.db"),
        "A\nB,50\n",
        "",
        "[{\"code\":\"B\",\"amount\":50}]\n",
        "NOT NULL constraint failed",
    );
}

#[test]
fn sqlite_import_uses_schema_conflict_actions() {
    check_import(
        include_bytes!("../fixtures/sqlite-import-ignore.db"),
        "A,900\nB,50\n",
        "",
        "[{\"code\":\"A\",\"amount\":25},\n{\"code\":\"B\",\"amount\":50}]\n",
        "",
    );
}

#[test]
fn sqlite_import_preserves_text_and_applies_storage_affinity() {
    check_import(
        include_bytes!("../fixtures/sqlite-import-affinity.db"),
        "001,50,2\n\"a'\n\tb\",3,NULL\n",
        "",
        "[{\"code\":\"001\",\"amount\":50,\"note\":\"2\"},\n{\"code\":\"a'\\n\\tb\",\"amount\":3,\"note\":\"NULL\"}]\n",
        "",
    );
    check_import(
        include_bytes!("../fixtures/sqlite-import-unique.db"),
        "B,50\n",
        "",
        "[{\"code\":\"A\",\"amount\":25},\n{\"code\":\"B\",\"amount\":50}]\n",
        "",
    );
}

#[test]
fn sqlite_import_keeps_trigger_effects_only_for_accepted_rows() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/entries.csv",
        b"A,900\nrejected,7\nB,50\n",
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("sqlite3 :memory: <<'SQL'\nCREATE TABLE postings(code TEXT UNIQUE,amount INT);\nCREATE TABLE audit(code TEXT);\nINSERT INTO postings VALUES('A',25);\nCREATE TRIGGER before_posting BEFORE INSERT ON postings BEGIN INSERT INTO audit VALUES(NEW.code); END;\nCREATE TRIGGER after_posting AFTER INSERT ON postings WHEN NEW.code='rejected' BEGIN SELECT RAISE(ABORT,'rejected payment'); END;\n.import --csv /entries.csv postings\nSELECT code,amount FROM postings ORDER BY rowid;\nSELECT code FROM audit;\nSQL").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "A|25\nB|50\nB\n");
    assert!(
        result.stderr.contains("UNIQUE constraint failed"),
        "{result:?}"
    );
    assert!(result.stderr.contains("rejected payment"), "{result:?}");
}

#[test]
fn sqlite_import_pads_missing_fields_with_null_without_column_defaults() {
    check_import(
        include_bytes!("../fixtures/sqlite-import-default.db"),
        "A\nB,50\n",
        "",
        "[{\"code\":\"A\",\"amount\":null},\n{\"code\":\"B\",\"amount\":50}]\n",
        "",
    );
}
