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

#[test]
fn date_uses_iana_abbreviations_in_explicit_default_reference_and_batch_output() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU date abbreviations, including historical and fractional offsets.
    for (zone, epoch, abbreviation, offset) in [
        ("Australia/Sydney", "1719756000", "AEST", "+1000"),
        ("America/St_Johns", "1704412800", "NST", "-0330"),
        ("Europe/Paris", "1720000000", "CEST", "+0200"),
        ("Asia/Shanghai", "0", "CST", "+0800"),
        ("Asia/Kathmandu", "1704186246", "+0545", "+0545"),
        ("Pacific/Chatham", "1704186246", "+1345", "+1345"),
        ("Pacific/Chatham", "1719911046", "+1245", "+1245"),
        ("America/Chicago", "-1", "CST", "-0600"),
        ("America/Chicago", "1710057599", "CST", "-0600"),
        ("America/Chicago", "1710057600", "CDT", "-0500"),
        (":australia/sydney", "1719756000", "AEST", "+1000"),
        ("US/Central", "-1", "CST", "-0600"),
    ] {
        let setup = shell.exec(&format!("touch -d @{epoch} reference")).unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        for input in [format!("-d @{epoch}"), "-r reference".into(), "-f -".into()] {
            for format in [" '+%Z|%z'", ""] {
                let command = format!("printf '@{epoch}\\n' | TZ={zone} date {input}{format}");
                let result = shell.exec(&command).unwrap();
                assert_eq!(result.exit_code, 0, "{command}: {result:?}");
                assert_eq!(result.stderr, "", "{command}");
                assert!(!result.used_typescript_bridge, "{command}");
                if format.is_empty() {
                    assert!(
                        result.stdout.contains(&format!(" {abbreviation} ")),
                        "{command}: {result:?}"
                    );
                } else {
                    assert_eq!(
                        result.stdout,
                        format!("{abbreviation}|{offset}\n"),
                        "{command}"
                    );
                }
            }
        }
    }
}

#[test]
fn date_local_inputs_resolve_target_offsets_and_reject_gaps() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU date cases: a gap is invalid, and a fold selects its first
    // occurrence. Explicit offsets select an instant even during a gap or fold.
    let cases = [
        ("2024-01-05 00:00", "1704430800 2024-01-05 00:00:00 -0500"),
        ("2024-07-05 00:00", "1720152000 2024-07-05 00:00:00 -0400"),
        ("2024-11-03 01:30", "1730611800 2024-11-03 01:30:00 -0400"),
        (
            "2024-11-03 01:30 -0500",
            "1730615400 2024-11-03 01:30:00 -0500",
        ),
        (
            "2024-01-05 00:00 -0400",
            "1704427200 2024-01-04 23:00:00 -0500",
        ),
        (
            "2024-01-05 00:00 UTC",
            "1704412800 2024-01-04 19:00:00 -0500",
        ),
        ("@1704430800", "1704430800 2024-01-05 00:00:00 -0500"),
        (
            "2024-03-10 02:30 -0500",
            "1710055800 2024-03-10 03:30:00 -0400",
        ),
    ];
    for (input, expected) in cases {
        let command = format!("TZ=America/New_York date -d '{input}' '+%s %F %T %z'");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, format!("{expected}\n"), "{command}");
        assert!(!result.used_typescript_bridge);
    }
    let input = cases
        .iter()
        .map(|(input, _)| *input)
        .collect::<Vec<_>>()
        .join("\n");
    let expected = cases
        .iter()
        .map(|(_, output)| *output)
        .collect::<Vec<_>>()
        .join("\n");
    let result = shell
        .exec(&format!(
            "printf '%s\\n' '{input}' | TZ=America/New_York date -f - '+%s %F %T %z'"
        ))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, format!("{expected}\n"));
    assert!(!result.used_typescript_bridge);

    for (command, expected) in [
        ("TZ=America/New_York date -d '2024-03-10 02:30' '+%s'", ""),
        (
            "printf '2024-03-10 02:30\\n2024-07-05 00:00\\n' | TZ=America/New_York date -f - '+%s'",
            "1720152000\n",
        ),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stdout, expected);
        assert_eq!(
            result.stderr,
            "date: unsupported or invalid date: 2024-03-10 02:30\n"
        );
        assert!(!result.used_typescript_bridge);
    }
    for zone in ["UTC", "America/New_York"] {
        let result = shell
            .exec(&format!(
                "TZ={zone} date -u -d '2024-07-05 00:00' '+%s %F %T %z'"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "1720137600 2024-07-05 00:00:00 +0000\n");
        assert_eq!(result.stderr, "");
    }
}
