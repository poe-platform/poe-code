use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn date_resolves_named_zones_at_each_epoch_and_file_timestamp() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU date output; no host command or host timezone is used by the test.
    for (zone, epoch, expected) in [
        (
            "America/Chicago",
            "1704186246",
            "2024-01-02T03:04:06.000000000|-0600",
        ),
        (
            "America/Chicago",
            "1719911046",
            "2024-07-02T04:04:06.000000000|-0500",
        ),
        (
            "Asia/Kathmandu",
            "1704186246",
            "2024-01-02T14:49:06.000000000|+0545",
        ),
        (
            "Asia/Kathmandu",
            "1719911046",
            "2024-07-02T14:49:06.000000000|+0545",
        ),
        (
            "Pacific/Chatham",
            "1704186246",
            "2024-01-02T22:49:06.000000000|+1345",
        ),
        (
            "Pacific/Chatham",
            "1719911046",
            "2024-07-02T21:49:06.000000000|+1245",
        ),
        (
            "America/Chicago",
            "-0.125",
            "1969-12-31T17:59:59.875000000|-0600",
        ),
        (
            "America/Chicago",
            "1709197446.125",
            "2024-02-29T03:04:06.125000000|-0600",
        ),
        (
            "America/Chicago",
            "1710057599",
            "2024-03-10T01:59:59.000000000|-0600",
        ),
        (
            "America/Chicago",
            "1710057600",
            "2024-03-10T03:00:00.000000000|-0500",
        ),
        (
            ":America/Chicago",
            "1704186246",
            "2024-01-02T03:04:06.000000000|-0600",
        ),
    ] {
        assert_eq!(
            shell
                .exec(&format!("touch -d @{epoch} reference"))
                .unwrap()
                .exit_code,
            0
        );
        for input in [format!("-d @{epoch}"), "-r reference".into()] {
            let command = format!("TZ={zone} date {input} '+%FT%T.%N|%z'");
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {result:?}");
            assert_eq!(result.stderr, "", "{command}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(result.stdout, format!("{expected}\n"), "{command}");
        }
    }
}

#[test]
fn date_batch_resolves_each_season_and_preserves_utc_and_fixed_offsets() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (zone, flags, expected) in [
        (
            "America/Chicago",
            "",
            "2024-01-02T03:04:06|-0600|CST\n2024-07-02T04:04:06|-0500|CDT\n",
        ),
        (
            "America/Chicago",
            "-u",
            "2024-01-02T09:04:06|+0000|UTC\n2024-07-02T09:04:06|+0000|UTC\n",
        ),
        (
            "UTC",
            "",
            "2024-01-02T09:04:06|+0000|UTC\n2024-07-02T09:04:06|+0000|UTC\n",
        ),
        (
            "UTC-05:45",
            "",
            "2024-01-02T14:49:06|+0545|UTC\n2024-07-02T14:49:06|+0545|UTC\n",
        ),
        (
            "GMT+6",
            "",
            "2024-01-02T03:04:06|-0600|GMT\n2024-07-02T03:04:06|-0600|GMT\n",
        ),
        (
            "+05:45",
            "",
            "2024-01-02T14:49:06|+0545|UTC\n2024-07-02T14:49:06|+0545|UTC\n",
        ),
        (
            "Unknown/Timezone",
            "",
            "2024-01-02T09:04:06|+0000|UTC\n2024-07-02T09:04:06|+0000|UTC\n",
        ),
        (
            "",
            "",
            "2024-01-02T09:04:06|+0000|UTC\n2024-07-02T09:04:06|+0000|UTC\n",
        ),
    ] {
        let command = format!(
            "printf '@1704186246\\n@1719911046\\n' | TZ='{zone}' date {flags} -f - '+%FT%T|%z|%Z'"
        );
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.stdout, expected, "{command}");
    }
}

#[test]
fn printf_uses_the_same_epoch_specific_zone_fields() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("TZ=America/Chicago printf '%(%FT%T|%z|%Z)T\\n' 1704186246 1719911046")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        result.stdout,
        "2024-01-02T03:04:06|-0600|CST\n2024-07-02T04:04:06|-0500|CDT\n"
    );
}
