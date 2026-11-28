use safe_bash_rust::Shell;

#[test]
fn tar_wildcard_operands_are_anchored_at_the_archive_root() {
    for (command, expected) in [
        ("tar tf accounts.tar --wildcards 'paid.*'", "paid.csv\n"),
        (
            "tar xOf accounts.tar --wildcards 'paid.*'",
            "Current period",
        ),
        (
            "tar --delete -f accounts.tar --wildcards 'paid.*' && tar tf accounts.tar && tar xOf accounts.tar last-month/paid.csv",
            "last-month/paid.csv\nPrevious period",
        ),
        (
            "tar tf accounts.tar --wildcards 'last-month/paid.*'",
            "last-month/paid.csv\n",
        ),
        ("tar tf accounts.tar --exclude='paid.*'", ""),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec(
            "mkdir -p last-month; printf 'Current period' > paid.csv; printf 'Previous period' > last-month/paid.csv; tar cf accounts.tar paid.csv last-month/paid.csv",
        ).unwrap();
        assert_eq!(setup.exit_code, 0, "{}", setup.stderr);
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{command}");
        assert_eq!(result.stdout, expected, "{command}");
    }
}
