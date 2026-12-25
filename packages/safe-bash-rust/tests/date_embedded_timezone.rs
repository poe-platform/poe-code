use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn date_embedded_timezone_selects_input_instant_without_changing_output_zone() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Compact recorded GNU date outputs; no host clock or reference command.
    for (zone, flags, input, expected) in [
        (
            "UTC0",
            "",
            r#"TZ="EST5" 1970-01-01 00:00"#,
            "1970-01-01 05:00:00 +0000",
        ),
        (
            "UTC0",
            "",
            r#"TZ="XST-2:30" 1970-01-01 00:00"#,
            "1969-12-31 21:30:00 +0000",
        ),
        (
            "UTC0",
            "",
            r#"TZ="UTC0" 1970-01-01 00:00"#,
            "1970-01-01 00:00:00 +0000",
        ),
        (
            "UTC0",
            "",
            "1970-01-01 00:00 -0500",
            "1970-01-01 05:00:00 +0000",
        ),
        (
            "UTC0",
            "",
            r#"TZ="EST5" 1970-01-01 00:00 +0200"#,
            "1969-12-31 22:00:00 +0000",
        ),
        (
            "UTC-02",
            "",
            r#"TZ="UTC0" 1970-01-01 00:00"#,
            "1970-01-01 02:00:00 +0200",
        ),
        (
            "UTC-02",
            "-u",
            r#"TZ="EST5" 1970-01-01 00:00"#,
            "1970-01-01 05:00:00 +0000",
        ),
        (
            "UTC0",
            "",
            r#"TZ="EST5" 1970-01-01 00:00 1 hour"#,
            "1970-01-01 06:00:00 +0000",
        ),
        (
            "UTC0",
            "",
            r#"TZ="America/New_York" 2024-07-05 00:00"#,
            "2024-07-05 04:00:00 +0000",
        ),
        (
            "UTC0",
            "",
            r#"  TZ="UTC0"   1970-01-01 00:00"#,
            "1970-01-01 00:00:00 +0000",
        ),
        ("UTC0", "", r#"TZ="EST5" @0"#, "1970-01-01 00:00:00 +0000"),
    ] {
        let command = format!("LC_ALL=C TZ={zone} date {flags} -d '{input}' '+%F %T %z'");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, format!("{expected}\n"), "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge);
    }
    for input in [
        r#"TZ="EST5 1970-01-01 00:00"#,
        "TZ=EST5 1970-01-01 00:00",
        r#"TZ="UTC0" invalid"#,
        r#"TZ="UTC0" TZ="EST5" 1970-01-01 00:00"#,
        r#"TZ="America/New_York" 2024-03-10 02:30"#,
    ] {
        let result = shell
            .exec(&format!("TZ=UTC0 date -d '{input}' '+%F %T %z'"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{input}: {result:?}");
        assert_eq!(result.stdout, "", "{input}");
        assert!(!result.stderr.is_empty(), "{input}");
        assert!(!result.used_typescript_bridge);
    }
    let result = shell
        .exec(r#"TZ=UTC0 date -d '1970-01-01 00:00' '+%F %T %z'"#)
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "1970-01-01 00:00:00 +0000\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn date_batch_keeps_embedded_timezone_local_to_each_input() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec(r#"printf '%s\n' 'TZ="EST5" 1970-01-01 00:00' '1970-01-01 00:00' 'TZ="UTC0" 1970-01-01 00:00' | TZ=UTC0 date -f - '+%F %T %z'"#).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        result.stdout,
        "1970-01-01 05:00:00 +0000\n1970-01-01 00:00:00 +0000\n1970-01-01 00:00:00 +0000\n"
    );
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}
