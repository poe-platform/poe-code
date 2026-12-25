use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn slash_calendar_dates_match_recorded_gnu_outputs() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU coreutils 9.4 outputs in UTC; no reference process is needed.
    for (spec, expected) in [
        ("02/29/1996 1 year", "1997-03-01 00:00:00 +0000\n"),
        ("08/01/97 6:00", "1997-08-01 06:00:00 +0000\n"),
        ("1997/08/01 06:00", "1997-08-01 06:00:00 +0000\n"),
        ("1997-08-01 06:00", "1997-08-01 06:00:00 +0000\n"),
        ("02/29/1996", "1996-02-29 00:00:00 +0000\n"),
        ("08/01/68", "2068-08-01 00:00:00 +0000\n"),
        ("08/01/69", "1969-08-01 00:00:00 +0000\n"),
        ("1/2/00", "2000-01-02 00:00:00 +0000\n"),
        ("1/2/3", "0003-01-02 00:00:00 +0000\n"),
        ("1/2/003", "0003-01-02 00:00:00 +0000\n"),
        ("0068/08/01", "0068-08-01 00:00:00 +0000\n"),
        ("08/01/97 06:00 +0200", "1997-08-01 04:00:00 +0000\n"),
    ] {
        let command = format!("LC_ALL=C TZ=UTC0 date -d '{spec}' '+%F %T %z'");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, expected, "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
    }
}

#[test]
fn slash_calendar_dates_reject_invalid_components() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for spec in [
        "02/29/1997",
        "1997/13/01",
        "00/01/97",
        "08/00/97",
        "08/32/97",
        "08//97",
        "08/01/97/01",
        "08/01/nope",
        "08/01/97 24:00",
        "123/08/01",
        "999999999999999999/08/01",
    ] {
        let result = shell
            .exec(&format!("LC_ALL=C TZ=UTC0 date -d '{spec}' '+%F %T %z'"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{spec}: {result:?}");
        assert_eq!(result.stdout, "", "{spec}");
        assert!(result.stderr.contains("invalid date"), "{spec}: {result:?}");
        assert!(!result.used_typescript_bridge, "{spec}");
    }
}
