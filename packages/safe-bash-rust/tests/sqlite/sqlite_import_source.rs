use safe_bash_rust::Shell;

#[test]
fn sqlite_import_source_error_obeys_bail() {
    for bail in ["on", "off"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!(
            "sqlite3 ledger.db <<'SQL'\n.bail {bail}\n.import --csv missing.csv postings\nSELECT 42;\nSQL"
        )).unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stderr, "Error: cannot open \"missing.csv\"\n");
        assert_eq!(result.stdout, if bail == "on" { "" } else { "42\n" });
    }
}

#[test]
fn sqlite_import_unreadable_source_fails_without_posting() {
    for source in ["missing.csv", "directory.csv"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell
            .exec("mkdir directory.csv; sqlite3 ledger.db 'CREATE TABLE postings(code,amount);'")
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let import = shell
            .exec(&format!(
                "sqlite3 ledger.db '.import --csv {source} postings' && echo posted"
            ))
            .unwrap();
        assert_eq!(import.exit_code, 1, "{import:?}");
        assert_eq!(import.stdout, "");
        assert_eq!(import.stderr, format!("Error: cannot open \"{source}\"\n"));
        let count = shell
            .exec("sqlite3 ledger.db 'SELECT count(*) FROM postings;'")
            .unwrap();
        assert_eq!(count.exit_code, 0, "{count:?}");
        assert_eq!(count.stdout, "0\n");
    }
}

#[test]
fn sqlite_import_readable_source_posts_payment() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 ledger.db 'CREATE TABLE postings(code,amount);'; printf 'PAYMENT,10\\n' > payment.csv; sqlite3 ledger.db '.import --csv payment.csv postings' && echo posted; sqlite3 ledger.db 'SELECT code,amount FROM postings;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "posted\nPAYMENT|10\n");
    assert_eq!(result.stderr, "");
}
