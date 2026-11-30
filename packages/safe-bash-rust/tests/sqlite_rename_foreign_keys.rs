use safe_bash_rust::Shell;

#[test]
fn renamed_parent_foreign_keys_enforce_after_reopen_and_rollback() {
    for foreign_keys in ["ON", "OFF"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec(&format!(r#"sqlite3 /db <<'SQL'
PRAGMA foreign_keys={foreign_keys};
CREATE TABLE parent(id INTEGER PRIMARY KEY, region TEXT, ancestor INTEGER REFERENCES parent(id), UNIQUE(id,region));
CREATE TABLE child(id REFERENCES parent(id));
CREATE TABLE composite(id,region,FOREIGN KEY(id,region) REFERENCES parent(id,region));
CREATE TABLE implicit(id REFERENCES parent);
INSERT INTO parent VALUES(1,'west',NULL);
BEGIN;
ALTER TABLE parent RENAME TO discarded;
ROLLBACK;
SAVEPOINT saved;
ALTER TABLE parent RENAME TO discarded;
ROLLBACK TO saved;
RELEASE saved;
ALTER TABLE parent RENAME TO "new parent";
SQL"#)).unwrap();
        assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
        assert!(!setup.used_typescript_bridge);
        let schema = shell.exec("sqlite3 /db .schema").unwrap();
        assert_eq!(schema.exit_code, 0, "{schema:?}");
        assert!(
            schema.stdout.contains("REFERENCES \"new parent\""),
            "{schema:?}"
        );
        assert!(!schema.stdout.contains("REFERENCES parent"), "{schema:?}");
        let valid = shell
            .exec(
                r#"sqlite3 /db <<'SQL'
PRAGMA foreign_keys=ON;
INSERT INTO "new parent" VALUES(2,'east',1);
INSERT INTO child VALUES(2);
INSERT INTO composite VALUES(1,'west');
INSERT INTO implicit VALUES(1);
SELECT id FROM child;
SQL"#,
            )
            .unwrap();
        assert_eq!(
            (
                valid.exit_code,
                valid.stdout.as_str(),
                valid.stderr.as_str()
            ),
            (0, "2\n", "")
        );
        assert!(!valid.used_typescript_bridge);
        for invalid in [
            "INSERT INTO child VALUES(99)",
            "INSERT INTO composite VALUES(99,1)",
            "INSERT INTO implicit VALUES(99)",
            "INSERT INTO \"new parent\" VALUES(3,NULL,99)",
        ] {
            let result = shell
                .exec(&format!("sqlite3 /db 'PRAGMA foreign_keys=ON; {invalid};'"))
                .unwrap();
            assert_eq!(result.exit_code, 1, "{result:?}");
            assert!(
                result.stderr.contains("FOREIGN KEY constraint failed"),
                "{result:?}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}
