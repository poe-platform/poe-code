use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn sqlite_import_pads_missing_fields_with_null_and_preserves_empty_text() {
    let fixture = include_bytes!("../fixtures/sqlite-import-null.db");

    for existing in [true, false] {
        let (mut shell, fs) = Shell::with_memory_fs();
        if existing {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/ledger.db",
                fixture,
                &Default::default(),
            ))
            .unwrap();
        }
        let header = if existing { "" } else { "code,amount,note\n" };
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/entries.csv",
            format!("{header}A\nB,\nC,\"\",\nD,25,reported\n").as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let imported = shell
            .exec("sqlite3 /ledger.db '.import --csv /entries.csv postings'")
            .unwrap();
        assert_eq!(imported.exit_code, 0, "{imported:?}");
        assert!(!imported.used_typescript_bridge);

        let rows = shell.exec("sqlite3 /ledger.db 'SELECT code,quote(amount),quote(note) FROM postings ORDER BY code; SELECT code,amount IS NULL,count(amount) FROM postings GROUP BY code ORDER BY code;'").unwrap();
        assert_eq!(rows.exit_code, 0, "existing={existing}: {rows:?}");
        assert_eq!(rows.stderr, "");
        assert_eq!(
            rows.stdout,
            "A|NULL|NULL\nB|''|NULL\nC|''|''\nD|'25'|'reported'\nA|1|0\nB|0|1\nC|0|1\nD|0|1\n"
        );

        let report = shell
            .exec("sqlite3 /ledger.db 'SELECT code,count(amount) FROM postings GROUP BY code ORDER BY code;'")
            .unwrap();
        assert_eq!(report.exit_code, 0, "{report:?}");
        assert_eq!(report.stdout, "A|0\nB|1\nC|1\nD|1\n");
        assert_eq!(report.stderr, "");
    }
}
