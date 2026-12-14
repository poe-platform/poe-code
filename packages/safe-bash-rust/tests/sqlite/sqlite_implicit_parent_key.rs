use safe_bash_rust::Shell;

#[test]
fn implicit_parent_key_uses_the_declared_primary_key() {
    for declaration in [
        "name TEXT,k INTEGER PRIMARY KEY",
        "name TEXT,k INTEGER,PRIMARY KEY(k)",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 :memory: <<'SQL'\nPRAGMA foreign_keys=ON; CREATE TABLE p({declaration}); CREATE TABLE c(k REFERENCES p); INSERT INTO p(name,k) VALUES('first',4),(9,5); INSERT INTO c VALUES(4); UPDATE c SET k=5; SELECT k FROM c; PRAGMA foreign_key_check;\nSQL")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, "5\n");
    }
}

#[test]
fn implicit_parent_key_rejects_values_from_non_key_columns() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /db 'PRAGMA foreign_keys=ON; CREATE TABLE p(name,k INTEGER PRIMARY KEY); CREATE TABLE c(k REFERENCES p); INSERT INTO p VALUES(9,4); INSERT INTO c VALUES(9);'").unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(result.stderr.contains("FOREIGN KEY constraint failed"));
    let result = shell.exec("sqlite3 /db 'SELECT count(*) FROM c; INSERT INTO c VALUES(4),(9); PRAGMA foreign_key_check;'").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, "0\nc|2|p|0\n");
}

#[test]
fn implicit_composite_parent_key_preserves_key_order_and_metadata() {
    for constraint in ["", "DEFERRABLE INITIALLY DEFERRED"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec(&format!("sqlite3 /db <<'SQL'\nCREATE TABLE p(extra,b INTEGER,a TEXT COLLATE NOCASE,PRIMARY KEY(a,b)); CREATE TABLE c(x TEXT,y TEXT,FOREIGN KEY(x,y) REFERENCES p {constraint}); INSERT INTO p VALUES('unused',7,'North');\nSQL")).unwrap();
        assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
        let result = shell.exec("sqlite3 /db <<'SQL'\nPRAGMA foreign_keys=ON; BEGIN; INSERT INTO c VALUES('north','007'),(NULL,'999'); COMMIT; SELECT * FROM c; PRAGMA foreign_key_check;\nSQL").unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, "north|007\n|999\n");
    }
}
