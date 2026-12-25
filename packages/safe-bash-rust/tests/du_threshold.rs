use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn native_threshold_radices_match_recorded_gnu_output() {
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
             chmod 644 tree/*; chmod 755 tree; \
             ln tree/seven tree/hard; ln -s seven tree/link",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    // Recorded GNU coreutils 9.10 boundary cases. Reference commands never run
    // here; every case exercises the native implementation and in-memory FUSE.
    let all = "7\ttree/seven\n8\ttree/eight\n15\ttree/fifteen\n16\ttree/sixteen\n";
    let eight_up = "8\ttree/eight\n15\ttree/fifteen\n16\ttree/sixteen\n";
    let eight_down = "7\ttree/seven\n8\ttree/eight\n";
    for (threshold, expected) in [
        ("8", eight_up),
        ("010", eight_up),
        ("+010", eight_up),
        ("16", "16\ttree/sixteen\n"),
        ("0x10", "16\ttree/sixteen\n"),
        ("+0X10", "16\ttree/sixteen\n"),
        ("0xF", "15\ttree/fifteen\n16\ttree/sixteen\n"),
        ("-8", eight_down),
        ("-010", eight_down),
        ("-0x10", all),
        ("0", all),
        ("00", all),
        ("0x0", all),
        ("010K", ""),
        ("0x10kB", ""),
        ("-0x10KiB", all),
    ] {
        let result = shell
            .exec(&format!(
                "du -b --threshold={threshold} tree/seven tree/eight tree/fifteen tree/sixteen"
            ))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{threshold}"
        );
        assert_eq!(result.stdout, expected, "{threshold}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before, "{threshold}");
    }
    for (script, expected) in [
        ("du -b -t010 tree/eight", "8\ttree/eight\n"),
        ("du -b -t 0x10 tree/sixteen", "16\ttree/sixteen\n"),
        ("du -b --threshold 010 tree/eight", "8\ttree/eight\n"),
        ("du -b -t010 tree", "51\ttree\n"),
        (
            "du -b -t0 tree/seven tree/hard tree/link",
            "7\ttree/seven\n5\ttree/link\n",
        ),
        // Block-size parsing remains decimal, even with leading zeroes.
        ("du -b -B010 tree", "6\ttree\n"),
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
        let error = shell.exec("du -ab -t010 tree").unwrap_err();
        assert!(error.contains(diagnostic), "{error}");
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn malformed_threshold_radices_fail_before_filesystem_access() {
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
    for threshold in [
        "09",
        "+09",
        "-09",
        "08K",
        "0x",
        "0xg",
        "0xK",
        "0b10",
        "--010",
        "+-0x10",
        "-00",
        "-0x0",
        "-0x0K",
        "0x10000000000000000",
        "02000000000000000000000",
        "0xffffffffffffffffK",
    ] {
        let result = shell.exec(&format!("du -b -t{threshold} missing")).unwrap();
        assert_eq!(result.exit_code, 1, "{threshold}");
        assert_eq!(result.stdout, "", "{threshold}");
        assert!(
            result.stderr.contains("threshold") || result.stderr.contains("block size"),
            "{threshold}: {}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge);
    }
}
