use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn date_honors_posix_fixed_offsets_and_names() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU date outputs; tests never consult the host clock or timezone.
    for (zone, expected) in [
        ("XXX12:34:56", "1969-12-31 11:25:04 -12:34:56 XXX"),
        ("XXX-12:34:56", "1970-01-01 12:34:56 +12:34:56 XXX"),
        ("XXX-1:02:03", "1970-01-01 01:02:03 +01:02:03 XXX"),
        ("XXX-12", "1970-01-01 12:00:00 +12:00:00 XXX"),
        ("XXX0:01", "1969-12-31 23:59:00 -00:01:00 XXX"),
        ("JST-9", "1970-01-01 09:00:00 +09:00:00 JST"),
        ("<+0545>-5:45", "1970-01-01 05:45:00 +05:45:00 +0545"),
        (":XXX-1:02:03", "1970-01-01 01:02:03 +01:02:03 XXX"),
        ("UTC0", "1970-01-01 00:00:00 +00:00:00 UTC"),
        ("America/New_York", "1969-12-31 19:00:00 -05:00:00 EST"),
    ] {
        let command = format!("LC_ALL=C TZ='{zone}' date -d @0 '+%F %T %::z %Z'");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, format!("{expected}\n"), "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
    }
    for (flags, input, expected) in [
        (
            "",
            "1970-01-01 01:02:03",
            "0 1970-01-01 01:02:03 +01:02:03 XXX",
        ),
        ("-u", "@0", "0 1970-01-01 00:00:00 +00:00:00 UTC"),
    ] {
        let command = format!("TZ=XXX-1:02:03 date {flags} -d '{input}' '+%s %F %T %::z %Z'");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, format!("{expected}\n"), "{command}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn date_resolves_posix_dst_transitions_and_local_inputs() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU date outputs for an explicit POSIX DST rule.
    for (input, expected) in [
        (
            "1969-12-31 23:59:59.999999999 UTC",
            "1969-12-31T18:59:59.999999999|-1|1970-01-3|-0500|EST",
        ),
        (
            "@-0.000000001",
            "1969-12-31T18:59:59.999999999|-1|1970-01-3|-0500|EST",
        ),
        (
            "@-1.000000001",
            "1969-12-31T18:59:58.999999999|-2|1970-01-3|-0500|EST",
        ),
        (
            "@253402300799.999999999",
            "9999-12-31T18:59:59.999999999|253402300799|9999-52-5|-0500|EST",
        ),
        (
            "2000-02-29 12:34:56 UTC",
            "2000-02-29T07:34:56.000000000|951827696|2000-09-2|-0500|EST",
        ),
        (
            "2024-12-30 12:00 UTC",
            "2024-12-30T07:00:00.000000000|1735560000|2025-01-1|-0500|EST",
        ),
        (
            "2021-01-01 00:00 UTC",
            "2020-12-31T19:00:00.000000000|1609459200|2020-53-4|-0500|EST",
        ),
        (
            "2024-03-10 01:59:59",
            "2024-03-10T01:59:59.000000000|1710053999|2024-10-7|-0500|EST",
        ),
        (
            "2024-11-03 01:30:00",
            "2024-11-03T01:30:00.000000000|1730611800|2024-44-7|-0400|EDT",
        ),
        (
            "2024-01-31 +1 month",
            "2024-03-02T00:00:00.000000000|1709355600|2024-09-6|-0500|EST",
        ),
        (
            "2024-02-29 +1 year",
            "2025-03-01T00:00:00.000000000|1740805200|2025-09-6|-0500|EST",
        ),
        (
            "@1710053999",
            "2024-03-10T01:59:59.000000000|1710053999|2024-10-7|-0500|EST",
        ),
        (
            "@1710054000",
            "2024-03-10T03:00:00.000000000|1710054000|2024-10-7|-0400|EDT",
        ),
        (
            "@1730613599",
            "2024-11-03T01:59:59.000000000|1730613599|2024-44-7|-0400|EDT",
        ),
        (
            "@1730613600",
            "2024-11-03T01:00:00.000000000|1730613600|2024-44-7|-0500|EST",
        ),
    ] {
        let command = format!(
            "LC_ALL=C TZ=EST5EDT,M3.2.0/2,M11.1.0/2 date -d '{input}' '+%Y-%m-%dT%H:%M:%S.%N|%s|%G-%V-%u|%z|%Z'"
        );
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, format!("{expected}\n"), "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
    }
    let result = shell
        .exec("TZ=EST5EDT,M3.2.0/2,M11.1.0/2 date -d '2024-03-10 02:30:00' '+%s'")
        .unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(result.stdout, "");
    assert_eq!(
        result.stderr,
        "date: unsupported or invalid date: 2024-03-10 02:30:00\n"
    );
    assert!(!result.used_typescript_bridge);
}
