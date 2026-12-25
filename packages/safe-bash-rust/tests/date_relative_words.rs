use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn date_accepts_relative_amount_words_without_a_bridge() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU coreutils outputs with an explicit base, independent of the host clock.
    for (relative, expected) in [
        ("next second", "1997-01-19 08:17:49"),
        ("last day", "1997-01-18 08:17:48"),
        ("this minute", "1997-01-19 08:17:48"),
        ("this hour", "1997-01-19 08:17:48"),
        ("this week", "1997-01-19 08:17:48"),
        ("this month", "1997-01-19 08:17:48"),
        ("this year", "1997-01-19 08:17:48"),
        ("1 day", "1997-01-20 08:17:48"),
        ("1 second", "1997-01-19 08:17:49"),
        ("last second", "1997-01-19 08:17:47"),
        ("this second", "1997-01-19 08:17:48"),
        ("next month", "1997-02-19 08:17:48"),
        ("last year", "1996-01-19 08:17:48"),
        ("NEXT SECONDS", "1997-01-19 08:17:49"),
        ("last day ago", "1997-01-20 08:17:48"),
        ("next second ago", "1997-01-19 08:17:47"),
    ] {
        let command =
            format!("LC_ALL=C TZ=UTC0 date -d '1997-01-19 08:17:48 {relative}' '+%F %T %z'");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, format!("{expected} +0000\n"), "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge);
    }
    for relative in ["next", "last", "this", "next nonsense", "next second junk"] {
        let input = format!("1997-01-19 08:17:48 {relative}");
        let result = shell
            .exec(&format!("LC_ALL=C TZ=UTC0 date -d '{input}' '+%F %T %z'"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{input}: {result:?}");
        assert_eq!(result.stdout, "", "{input}");
        assert_eq!(
            result.stderr,
            format!("date: unsupported or invalid date: {input}\n")
        );
        assert!(!result.used_typescript_bridge);
    }
}
