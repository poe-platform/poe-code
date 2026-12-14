use safe_bash_rust::Shell;

#[test]
fn sqlite_backup_reports_write_failures_and_skips_success_branch() {
    for (setup, destination) in [
        ("mkdir copies", "copies"),
        ("echo keep > copies", "copies/ledger.db"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "sqlite3 db 'CREATE TABLE invoices(id); INSERT INTO invoices VALUES(7);'; {setup}"
            ))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        let result = shell
            .exec(&format!("sqlite3 db '.backup {destination}' && echo saved"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{destination}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            format!("Error: cannot open \"{destination}\"\n")
        );
        let result = shell.exec("sqlite3 db 'SELECT id FROM invoices'").unwrap();
        assert_eq!((result.exit_code, result.stdout.as_str()), (0, "7\n"));
        let result = shell
            .exec("if test -d copies; then echo directory; else cat copies; fi")
            .unwrap();
        assert_eq!(
            result.stdout,
            if destination == "copies" {
                "directory\n"
            } else {
                "keep\n"
            }
        );
    }
}

#[test]
fn sqlite_backup_creates_readable_copy_inside_directory() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 db 'CREATE TABLE invoices(id); INSERT INTO invoices VALUES(7);'; mkdir copies; sqlite3 db '.backup copies/ledger.db' && echo saved; sqlite3 copies/ledger.db 'SELECT id FROM invoices'").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, "saved\n7\n");
}
