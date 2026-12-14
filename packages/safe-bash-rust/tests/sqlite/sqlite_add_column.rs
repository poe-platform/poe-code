use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn added_quoted_column_survives_reopening() {
    let pristine = include_bytes!("../fixtures/sqlite-add-quoted-column.db");
    for identifier in [
        "\"tax amount\"",
        "`tax amount`",
        "[tax amount]",
        "'tax amount'",
    ] {
        for keyword in ["COLUMN ", ""] {
            let fs = Arc::new(MemoryVfs::new());
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/ledger.db",
                pristine,
                &Default::default(),
            ))
            .unwrap();
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    cwd: Some("/".into()),
                    env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
                },
            );
            let result = shell.exec(&format!(
                "sqlite3 ledger.db <<'SQL'\nALTER TABLE invoice ADD {keyword}{identifier} INT DEFAULT 7;\nSQL"
            )).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stderr, "");
            let reopened = shell.exec("sqlite3 ledger.db <<'SQL'\nPRAGMA table_info(invoice); INSERT INTO invoice(id,\"tax amount\") VALUES(2,17); SELECT id,\"tax amount\" FROM invoice ORDER BY id;\nSQL").unwrap();
            assert_eq!(
                reopened.exit_code, 0,
                "{identifier} {keyword}: {reopened:?}"
            );
            assert_eq!(
                reopened.stdout, "0|id|INTEGER|0||0\n1|tax amount|INT|0|7|0\n1|7\n2|17\n",
                "{identifier} {keyword}"
            );
        }
    }
}
