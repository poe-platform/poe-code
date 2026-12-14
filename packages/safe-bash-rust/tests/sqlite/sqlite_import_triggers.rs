use safe_bash_rust::Shell;

#[test]
fn sqlite_import_trigger_abort_rolls_back_only_the_rejected_row() {
    for timing in ["BEFORE", "AFTER"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec(&format!(
            "sqlite3 /ledger.db \"CREATE TABLE postings(code TEXT,amount INT); CREATE TABLE audit(code TEXT); CREATE TRIGGER on_hold {timing} INSERT ON postings WHEN NEW.code='HOLD' BEGIN INSERT INTO audit VALUES(NEW.code); SELECT RAISE(ABORT,'on hold'); END;\""
        )).unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        shell
            .exec("printf 'FIRST,3\\nHOLD,10\\nOK,5\\n' > /entries.csv")
            .unwrap();
        let import = shell
            .exec("sqlite3 /ledger.db '.import --csv /entries.csv postings'")
            .unwrap();
        assert_eq!(import.exit_code, 0, "{timing}: {import:?}");
        let stored = shell.exec("sqlite3 /ledger.db 'SELECT code,amount FROM postings ORDER BY rowid; SELECT count(*) FROM audit; PRAGMA integrity_check;'").unwrap();
        assert_eq!(stored.exit_code, 0, "{stored:?}");
        assert_eq!(stored.stdout, "FIRST|3\nOK|5\n0\nok\n", "{timing}");
    }
}

#[test]
fn sqlite_import_trigger_fail_and_ignore_preserve_prior_effects() {
    for action in ["FAIL,'on hold'", "IGNORE"] {
        for timing in ["BEFORE", "AFTER"] {
            let (mut shell, _) = Shell::with_memory_fs();
            let setup = shell.exec(&format!(
                "sqlite3 /ledger.db \"CREATE TABLE postings(code TEXT,amount INT); CREATE TABLE audit(code TEXT); CREATE TRIGGER on_hold {timing} INSERT ON postings WHEN NEW.code='HOLD' BEGIN INSERT INTO audit VALUES(NEW.code); SELECT RAISE({action}); END;\""
            )).unwrap();
            assert_eq!(setup.exit_code, 0, "{setup:?}");
            shell
                .exec("printf 'HOLD,10\\nOK,5\\n' > /entries.csv")
                .unwrap();
            let import = shell
                .exec("sqlite3 /ledger.db '.import --csv /entries.csv postings'")
                .unwrap();
            assert_eq!(import.exit_code, 0, "{import:?}");
            let stored = shell.exec("sqlite3 /ledger.db 'SELECT code,amount FROM postings ORDER BY rowid; SELECT code FROM audit;'").unwrap();
            let expected = if timing == "BEFORE" {
                "OK|5\nHOLD\n"
            } else {
                "HOLD|10\nOK|5\nHOLD\n"
            };
            assert_eq!(stored.stdout, expected, "{timing} {action}");
        }
    }
}
