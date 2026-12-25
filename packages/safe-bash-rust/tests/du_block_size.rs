use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn block_sizes_match_recorded_gnu_output_through_uint64_max() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec(
            "mkdir tree; printf xxxxxxx > tree/seven; printf xxxxxxxx > tree/eight; \
             printf xxxxxxxxxxxxxxx > tree/fifteen; printf xxxxxxxxxxxxxxxx > tree/sixteen; \
             touch tree/empty; chmod 644 tree/*; chmod 755 tree; \
             ln tree/seven tree/hard; ln -s seven tree/link",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    // Recorded GNU coreutils 9.4 output, also matching the retained GNU 9.10
    // cases for 1E and UINT64_MAX. No host commands run in this test.
    let one = "1\ttree/seven\n1\ttree/eight\n1\ttree/fifteen\n1\ttree/sixteen\n";
    for (unit, expected) in [
        (
            "1",
            "7\ttree/seven\n8\ttree/eight\n15\ttree/fifteen\n16\ttree/sixteen\n",
        ),
        (
            "8",
            "1\ttree/seven\n1\ttree/eight\n2\ttree/fifteen\n2\ttree/sixteen\n",
        ),
        ("9007199254740991", one),
        ("9007199254740992", one),
        ("9007199254740993", one),
        ("1E", one),
        ("1EiB", one),
        ("1EB", one),
        ("15E", one),
        ("18EB", one),
        ("18446744073709551615", one),
    ] {
        let result = shell
            .exec(&format!(
                "du -b --block-size={unit} tree/seven tree/eight tree/fifteen tree/sixteen"
            ))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{unit}"
        );
        assert_eq!(result.stdout, expected, "{unit}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before, "{unit}");
    }
    for (script, expected) in [
        ("du -b -B18446744073709551615 tree/empty", "0\ttree/empty\n"),
        ("du -b -BE tree/seven", "1E\ttree/seven\n"),
        (
            "DU_BLOCK_SIZE=18446744073709551615 du --apparent-size tree/seven",
            "1\ttree/seven\n",
        ),
        (
            "du -b -B1E tree/seven tree/hard tree/link",
            "1\ttree/seven\n1\ttree/link\n",
        ),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{script}"
        );
        assert_eq!(result.stdout, expected, "{script}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before, "{script}");
    }
    // ls shares the block-size parser and rounding implementation.
    let listing = shell
        .exec("ls -ln --block-size=18446744073709551615 tree/seven")
        .unwrap();
    assert_eq!((listing.exit_code, listing.stderr.as_str()), (0, ""));
    assert_eq!(listing.stdout.split_whitespace().nth(4), Some("1"));
    assert!(!listing.used_typescript_bridge);
    assert_eq!(fs.export_entries().unwrap(), before);
    for (limits, diagnostic) in [
        (
            ShellLimits {
                max_output_bytes: 4,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_filesystem_operations: 1,
                ..Default::default()
            },
            "maxFileSystemOperations",
        ),
    ] {
        shell.set_limits(limits);
        let error = shell.exec("du -ab -B1E tree").unwrap_err();
        assert!(error.contains(diagnostic), "{error}");
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn invalid_block_sizes_fail_before_filesystem_access() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 0,
        ..Default::default()
    });
    // Recorded GNU refusal controls: UINT64_MAX + 1, overflowing suffixes,
    // zero, and malformed units all fail without producing a listing.
    for unit in [
        "18446744073709551616",
        "184467440737095516160",
        "16E",
        "19EB",
        "1Z",
        "0",
        "0E",
        "1EE",
        "-1",
    ] {
        let result = shell
            .exec(&format!("du -b --block-size={unit} missing"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{unit}");
        assert_eq!(result.stdout, "", "{unit}");
        assert!(
            result.stderr.contains("block size"),
            "{unit}: {}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge);
    }
    // The shared size parser must not let an unsigned block unit wrap into a
    // negative signed threshold (or overflow when its sign is reversed).
    for threshold in ["18446744073709551615", "-9223372036854775808"] {
        let result = shell
            .exec(&format!("du -b --threshold={threshold} missing"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{threshold}");
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
    }
}
