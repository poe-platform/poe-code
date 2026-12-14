use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;

#[test]
fn sqlite_year_modifiers_persist_shifted_expiration_dates() {
    for (modifier, expected) in [
        ("+1 year", "2025-03-15"),
        ("-11 years", "2013-03-15"),
        ("+12 months", "2025-03-15"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!(
                    "sqlite3 db \"CREATE TABLE policies(expires TEXT); INSERT INTO policies VALUES(date('2024-03-15','{modifier}'));\""
                ),
                ExecOptions {
                    cwd: Some("/".into()),
                    env: BTreeMap::from([
                        ("LC_ALL".into(), "C".into()),
                        ("TZ".into(), "UTC".into()),
                    ]),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "");

        let result = shell
            .exec("sqlite3 /db 'SELECT expires FROM policies; PRAGMA integrity_check;'")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, format!("{expected}\nok\n"), "{modifier}");
        assert_eq!(result.stderr, "");
    }
}
