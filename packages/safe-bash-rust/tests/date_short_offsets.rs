use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn date_accepts_gnu_single_digit_numeric_timezones() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // GNU coreutils 9.7 date/1, with the original recorded output.
    let result = shell
        .exec("LC_ALL=C TZ=UTC0 date -d '1997-01-19 08:17:48 +0' '+%% %a %A %b %B'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "% Sun Sunday Jan January\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);

    // Recorded GNU date outputs; no reference process is run by the test.
    for (offset, expected) in [
        ("+0", "1997-01-19T08:17:48"),
        ("+1", "1997-01-19T07:17:48"),
        ("-1", "1997-01-19T09:17:48"),
        ("+9", "1997-01-18T23:17:48"),
        ("+01", "1997-01-19T07:17:48"),
        ("-01", "1997-01-19T09:17:48"),
        ("+0130", "1997-01-19T06:47:48"),
        ("+01:30", "1997-01-19T06:47:48"),
        ("+1:30", "1997-01-19T06:47:48"),
    ] {
        for input in [
            format!("1997-01-19 08:17:48 {offset}"),
            format!("1997-01-19T08:17:48{offset}"),
            format!("19 Jan 1997 08:17:48 {offset}"),
        ] {
            let result = shell
                .exec(&format!("TZ=UTC0 date -d '{input}' '+%FT%T'"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{input}: {result:?}");
            assert_eq!(result.stdout, format!("{expected}\n"), "{input}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
    for offset in ["+25", "-25", "+01:99", "+1:99", "+1:30:99", "+1x", "+1 UTC"] {
        let input = format!("1997-01-19 08:17:48 {offset}");
        let result = shell
            .exec(&format!("TZ=UTC0 date -d '{input}' '+%FT%T'"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{input}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            format!("date: unsupported or invalid date: {input}\n")
        );
        assert!(!result.used_typescript_bridge);
    }
}
