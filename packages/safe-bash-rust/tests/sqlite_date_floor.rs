use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;

#[test]
fn sqlite_date_floor_resolves_calendar_overflow() {
    for (expression, expected) in [
        ("date('2024-01-31','+1 month','floor')", "2024-02-29"),
        ("date('2023-01-31','+1 month','floor')", "2023-02-28"),
        ("date('2024-03-31','-1 month','floor')", "2024-02-29"),
        ("date('2024-05-31','-1 month','floor')", "2024-04-30"),
        ("date('2023-12-31','+2 months','floor')", "2024-02-29"),
        ("date('2024-02-29','+1 year','floor')", "2025-02-28"),
        ("date('2024-02-29','-1 year','floor')", "2023-02-28"),
        ("date('2024-02-29','+4 years','floor')", "2028-02-29"),
        ("date('2000-02-29','+100 years','floor')", "2100-02-28"),
        ("date('2024-01-31','+1 month')", "2024-03-02"),
        ("date('2024-01-31','+1 month','ceiling')", "2024-03-02"),
        ("date('2024-02-29','+1 year')", "2025-03-01"),
        ("date('2024-02-29','+1 year','ceiling')", "2025-03-01"),
        ("date('2024-01-28','+1 month','floor')", "2024-02-28"),
        ("date('2024-01-31','floor')", "2024-01-31"),
        ("date('2024-01-31','+1 month','FlOoR')", "2024-02-29"),
        (
            "date('2024-01-31','+1 month','floor','+1 month','floor')",
            "2024-03-29",
        ),
        (
            "date('2024-01-31','+1 month','ceiling','floor')",
            "2024-03-02",
        ),
        (
            "date('2024-01-31','+1 month','+1 day','floor')",
            "2024-03-03",
        ),
        (
            "date('2024-01-31','+1 month','+24 hours','floor')",
            "2024-03-03",
        ),
        (
            "date('2024-01-31','+1 month','+1440 minutes','floor')",
            "2024-03-03",
        ),
        (
            "date('2024-01-31','+1 month','+0 months','floor')",
            "2024-03-02",
        ),
        (
            "date('2024-01-31','+1 month','floor','floor')",
            "2024-02-27",
        ),
        (
            "date('2024-01-31','+1 month','start of month','floor')",
            "2024-02-28",
        ),
        (
            "date('2024-01-31','+1 month','weekday 1','floor')",
            "2024-03-02",
        ),
        (
            "strftime('%Y-%m-%d %H:%M:%S','2024-01-31 12:34:56','+1 month','floor')",
            "2024-02-29 12:34:56",
        ),
        ("julianday('2024-01-31','+1 month','floor')", "2460369.5"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("sqlite3 :memory: \"SELECT {expression};\""),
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
        assert_eq!(result.stdout, format!("{expected}\n"), "{expression}");
        assert_eq!(result.stderr, "");
    }
}
