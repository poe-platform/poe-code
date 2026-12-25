use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn cal_m_starts_weeks_on_monday_without_consuming_a_month() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // February 2024 starts on Thursday and has 29 days.
    let expected = [
        "   February 2024",
        "Mo Tu We Th Fr Sa Su",
        "          1  2  3  4",
        " 5  6  7  8  9 10 11",
        "12 13 14 15 16 17 18",
        "19 20 21 22 23 24 25",
        "26 27 28 29",
        "",
    ];
    for args in [
        "-m 2 2024",
        "-hm 2 2024",
        "-mh 2 2024",
        "-m --month=2 2024",
        "-m -d 2024-02",
        "-M 2 2024",
        "--monday 2 2024",
    ] {
        let result = shell.exec(&format!("LC_ALL=C cal {args}")).unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stderr, "", "{args}");
        assert_eq!(
            result.stdout.lines().map(str::trim_end).collect::<Vec<_>>(),
            expected,
            "{args}"
        );
        assert!(!result.used_typescript_bridge, "{args}");
    }
}

#[test]
fn month_selection_preserves_cal_and_ncal_defaults() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (script, first_row) in [
        ("cal 2 2024", "Su Mo Tu We Th Fr Sa"),
        ("cal --month=2 2024", "Su Mo Tu We Th Fr Sa"),
        ("cal -m -s 2 2024", "Su Mo Tu We Th Fr Sa"),
        ("ncal -m 2 2024", "Su     4 11 18 25"),
        ("ncal -hm2 2024", "Su     4 11 18 25"),
        ("ncal -M -m 2 2024", "Mo     5 12 19 26"),
        ("ncal -b -m 2 2024", "Su Mo Tu We Th Fr Sa"),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.exit_code, 0, "{script}: {result:?}");
        assert_eq!(result.stderr, "", "{script}");
        let mut lines = result.stdout.lines();
        assert_eq!(lines.next().unwrap().trim(), "February 2024", "{script}");
        assert_eq!(lines.next().unwrap().trim_end(), first_row, "{script}");
        assert!(!result.used_typescript_bridge, "{script}");
    }
}

#[test]
fn calendar_help_explains_both_m_dialects() {
    let (mut shell, _) = Shell::with_memory_fs();
    for command in ["cal", "ncal"] {
        let result = shell.exec(&format!("{command} --help")).unwrap();
        assert_eq!(result.exit_code, 0);
        assert!(result.stdout.contains("-m, --monday"));
        assert!(result.stdout.contains("show specified month (-m in ncal)"));
    }
}
