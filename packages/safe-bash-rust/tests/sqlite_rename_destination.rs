use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn table_rename_decodes_quoted_destination_before_saving() {
    for (destination, name) in [
        (r#""new ""table""#, "new \"table"),
        ("`new ``table`", "new `table"),
        (r#"[new "table]"#, "new \"table"),
        ("'new ''table'", "new 'table"),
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

        let mut child = Command::new("python3")
            .args([
                "-c",
                r#"
import sqlite3, sys
expected = sqlite3.connect(':memory:')
expected.executescript(sys.argv[1])
stored = sqlite3.connect(':memory:')
stored.deserialize(sys.stdin.buffer.read())
query = 'SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY name'
assert stored.execute(query).fetchall() == expected.execute(query).fetchall()
assert stored.execute('SELECT n FROM report').fetchall() == [(7,)]
assert stored.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
"#,
                &format!("{setup} {view}"),
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(
                &run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap(),
            )
            .unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(
            output.status.success(),
            "{destination}: {}",
            String::from_utf8_lossy(&output.stderr)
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
