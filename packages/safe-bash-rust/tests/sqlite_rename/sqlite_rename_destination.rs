// Native fixtures and readback recorded with SQLite 3.45.1 / Python 3.12.3.
// All native assertions passed with identical bytes in three fresh processes.
use safe_bash_checksum_engine::sha256_bytes;
use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn table_rename_decodes_quoted_destination_before_saving() {
    for (destination, name, expected) in [
        (
            r#""new ""table""#,
            "new \"table",
            [
                0xb8, 0xbf, 0x46, 0xf0, 0xce, 0x38, 0xc9, 0xb9, 0xbd, 0x92, 0x58, 0xed, 0xdd, 0x30,
                0xe8, 0x1d, 0xda, 0xd8, 0x00, 0xfb, 0x07, 0xc3, 0x60, 0xe6, 0x4b, 0xef, 0x0f, 0x7e,
                0x96, 0x5b, 0x76, 0xaf,
            ],
        ),
        (
            "`new ``table`",
            "new `table",
            [
                0x87, 0xe1, 0xe3, 0xbf, 0xb7, 0x7e, 0x56, 0x5b, 0xe6, 0x22, 0x91, 0x7d, 0xa9, 0x63,
                0xcc, 0x85, 0x4b, 0x57, 0x16, 0x9e, 0x73, 0xc1, 0x82, 0xe8, 0x93, 0x22, 0x71, 0x2d,
                0x60, 0x90, 0xb5, 0x64,
            ],
        ),
        (
            r#"[new "table]"#,
            "new \"table",
            [
                0xe5, 0xbf, 0x62, 0x72, 0x90, 0x6e, 0x3c, 0x50, 0xc8, 0x8d, 0xab, 0x41, 0x28, 0x1f,
                0xf5, 0x23, 0x94, 0xcd, 0x4b, 0x49, 0xa6, 0x2b, 0x46, 0xea, 0xa7, 0xfd, 0x9f, 0xfe,
                0x99, 0x99, 0x8e, 0x23,
            ],
        ),
        (
            "'new ''table'",
            "new 'table",
            [
                0x47, 0x20, 0x2a, 0xfd, 0xd2, 0x0c, 0x14, 0x21, 0xc7, 0x03, 0xc8, 0xc3, 0xc2, 0x59,
                0x65, 0xd4, 0x8a, 0x28, 0xee, 0xf4, 0x40, 0x2b, 0x02, 0x06, 0xea, 0xdb, 0x33, 0x4b,
                0xd8, 0x39, 0x8e, 0x52,
            ],
        ),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let setup = format!(
            "CREATE TABLE source(n); INSERT INTO source VALUES(7); ALTER TABLE source RENAME TO {destination};"
        );
        let schema = format!(
            "CREATE TABLE IF NOT EXISTS \"{}\"(n);\n",
            name.replace('"', "\"\"")
        );
        let result = shell
            .exec(&format!("sqlite3 /db <<'SQL'\n{setup}\n.schema\nSQL"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{destination}: {result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.stdout, schema, "{destination}");
        let view = format!("CREATE VIEW report AS SELECT n FROM {destination};");
        let result = shell
            .exec(&format!(
                "sqlite3 /db <<'SQL'\n{view} SELECT n FROM report;\nSQL"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{destination}: {result:?}");
        assert_eq!(result.stdout, "7\n");
        let reopened = shell.exec("sqlite3 /db 'SELECT n FROM report;'").unwrap();
        assert_eq!(reopened.exit_code, 0, "{destination}: {reopened:?}");
        assert_eq!(reopened.stdout, "7\n");

        // Native SQLite separately executed {setup} {view}; both databases returned
        // identical SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY name.
        // SELECT n FROM report => [(7,)]
        // PRAGMA integrity_check => [('ok',)]
        assert_eq!(
            sha256_bytes(
                &run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap()
            ),
            expected,
            "database bytes recorded after independent SQLite readback"
        );
    }
}

#[test]
fn table_rename_rejects_trailing_tokens_without_changing_schema_or_rows() {
    for destination in [
        r#""new ""table" extra"#,
        "`new ``table` extra",
        "[new table] extra",
        "renamed extra",
        "renamed.other",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell
            .exec("sqlite3 /db 'CREATE TABLE source(n); INSERT INTO source VALUES(7);'")
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec(&format!(
                "sqlite3 /db <<'SQL'\nALTER TABLE source RENAME TO {destination};\nSQL"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{destination}: {result:?}");
        assert!(result.stderr.contains("syntax error"), "{result:?}");
        let reopened = shell
            .exec("sqlite3 /db <<'SQL'\n.schema\nSELECT n FROM source;\nSQL")
            .unwrap();
        assert_eq!(reopened.exit_code, 0, "{destination}: {reopened:?}");
        assert_eq!(reopened.stdout, "CREATE TABLE source(n);\n7\n");
    }
}
