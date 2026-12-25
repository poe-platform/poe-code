use safe_bash_rust::vfs::fuse::FuseAttributes;
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, setattr_fuse_path, stat_fuse_path};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn fixture() -> (MemoryVfs, Shell) {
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
            "export LC_ALL=C TZ=UTC; mkdir -p tree/sub; printf abc > tree/a; \
         printf abcde > tree/sub/b; chmod 644 tree/a tree/sub/b; chmod 755 tree tree/sub; \
         ln tree/a hard; ln -s tree/a link; \
         touch -m -d @1704164646 tree/a; touch -a -d @1704164706 tree/a; \
         touch -d @1704164647 tree/sub/b; touch -d @1704164600 tree tree/sub",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    (fs, shell)
}

#[test]
fn native_du_timestamp_formats_match_recorded_gnu_output() {
    let (fs, mut shell) = fixture();
    let before = fs.export_entries().unwrap();
    // Captured GNU coreutils 9.10 full-iso case plus recorded GNU 9.4
    // controls with fixed UTC timestamps. No host reference process runs
    // in these tests; NativeOnly forbids a bridge.
    for (flags, expected) in [
        ("", "3\ttree/a\n"),
        ("--time", "3\t2024-01-02 03:04\ttree/a\n"),
        (
            "--time --time-style=full-iso",
            "3\t2024-01-02 03:04:06.000000000 +0000\ttree/a\n",
        ),
        (
            "--time --time-style long-iso",
            "3\t2024-01-02 03:04\ttree/a\n",
        ),
        ("--time --time-style=iso", "3\t2024-01-02\ttree/a\n"),
        ("--time --time-style=+%s", "3\t1704164646\ttree/a\n"),
        ("--time=access --time-style=+%s", "3\t1704164706\ttree/a\n"),
        ("--time=atime --time-style=+%s", "3\t1704164706\ttree/a\n"),
        ("--time=use --time-style=+%s", "3\t1704164706\ttree/a\n"),
        ("--time=a --time-style=+%s", "3\t1704164706\ttree/a\n"),
        (
            "--time=access --time --time-style=+%s",
            "3\t1704164646\ttree/a\n",
        ),
        ("--time-style=+ignored", "3\ttree/a\n"),
        ("--time --time-style=+", "3\t\ttree/a\n"),
        ("-0 --time --time-style=+%s", "3\t1704164646\ttree/a\0"),
    ] {
        let result = shell.exec(&format!("du -b {flags} tree/a")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{flags}"
        );
        assert_eq!(result.stdout, expected, "{flags}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
    for (script, expected) in [
        (
            "TIME_STYLE=+%s du -b --time tree/a",
            "3\t1704164646\ttree/a\n",
        ),
        (
            "TZ=Asia/Tokyo TIME_STYLE=+%H:%M du -b --time tree/a",
            "3\t12:04\ttree/a\n",
        ),
        (
            "TIME_STYLE=+ignored du -b --time --time-style=+%s tree/a",
            "3\t1704164646\ttree/a\n",
        ),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{script}"
        );
        assert_eq!(result.stdout, expected);
        assert!(!result.used_typescript_bridge);
    }
    let ctime = shell.exec("stat -c %Z tree/a").unwrap().stdout;
    for key in ["ctime", "status"] {
        let result = shell
            .exec(&format!("du -b --time={key} --time-style=+%s tree/a"))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, format!("3\t{}\ttree/a\n", ctime.trim()));
        assert!(!result.used_typescript_bridge);
    }
    assert_eq!(fs.export_entries().unwrap(), before);
}

#[test]
fn native_du_aggregates_only_included_timestamps() {
    let (fs, mut shell) = fixture();
    let before = fs.export_entries().unwrap();
    // Inode counts avoid assuming host directory allocation/size parity.
    for (flags, expected) in [
        (
            "-c tree",
            "2\t1704164647\ttree/sub\n4\t1704164647\ttree\n4\t1704164647\ttotal\n",
        ),
        ("-s tree", "4\t1704164647\ttree\n"),
        ("-S tree", "2\t1704164647\ttree/sub\n2\t1704164646\ttree\n"),
        (
            "--exclude=b tree",
            "1\t1704164600\ttree/sub\n3\t1704164646\ttree\n",
        ),
        (
            "-c tree/a hard",
            "1\t1704164646\ttree/a\n1\t1704164646\ttotal\n",
        ),
        (
            "-lc tree/a hard",
            "1\t1704164646\ttree/a\n1\t1704164646\thard\n2\t1704164646\ttotal\n",
        ),
        ("-L link", "1\t1704164646\tlink\n"),
        ("--max-depth=0 tree", "4\t1704164647\ttree\n"),
        ("--threshold=3 tree", "4\t1704164647\ttree\n"),
    ] {
        let result = shell
            .exec(&format!("du --inodes --time --time-style=+%s {flags}"))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{flags}"
        );
        assert_eq!(result.stdout, expected, "{flags}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn native_du_timestamp_errors_and_budgets_preserve_the_filesystem() {
    let (fs, mut shell) = fixture();
    let before = fs.export_entries().unwrap();
    for flags in ["--time=bad", "--time --time-style=bad", "--time-style"] {
        let result = shell.exec(&format!("du -b tree/a {flags}")).unwrap();
        assert_eq!(result.exit_code, 1, "{flags}");
        assert!(result.stdout.is_empty());
        assert!(!result.used_typescript_bridge);
    }
    let oversized = shell
        .exec("du -b --time --time-style=+%1000000000Y tree/a")
        .unwrap();
    assert_eq!((oversized.exit_code, oversized.stdout.as_str()), (1, ""));
    assert!(oversized.stderr.contains("format width limit exceeded"));
    for (limits, flags, diagnostic) in [
        (
            ShellLimits {
                max_output_bytes: 24,
                ..Default::default()
            },
            "--time-style=+%s",
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 100,
                ..Default::default()
            },
            "--time-style=+%1000Y",
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_memory_bytes: 8192,
                ..Default::default()
            },
            "--time-style=+%10000Y",
            "Memory budget exceeded",
        ),
        (
            ShellLimits {
                max_filesystem_operations: 1,
                ..Default::default()
            },
            "--time-style=+%s",
            "maxFileSystemOperations",
        ),
    ] {
        shell.set_limits(limits);
        let error = shell
            .exec(&format!("du -b --time {flags} tree"))
            .unwrap_err();
        assert!(error.contains(diagnostic), "{error}");
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn native_du_keeps_exact_provider_nanoseconds_and_negative_times() {
    let (fs, mut shell) = fixture();
    let fuse = fs.fuse();
    let before = fs.export_entries().unwrap();
    for (ns, expected) in [
        (
            1_704_164_646_123_456_789,
            "2024-01-02 03:04:06.123456789 +0000",
        ),
        (-1, "1969-12-31 23:59:59.999999999 +0000"),
    ] {
        run_fuse_future(setattr_fuse_path(
            &fuse,
            b"/tree/a",
            &FuseAttributes {
                mtime_ns: Some(ns),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        let stat = stat_fuse_path(&fuse, b"/tree/a", &Default::default()).unwrap();
        let result = shell
            .exec("du -b --time --time-style=full-iso tree/a")
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, format!("3\t{expected}\ttree/a\n"));
        assert!(!result.used_typescript_bridge);
        let after = stat_fuse_path(&fuse, b"/tree/a", &Default::default()).unwrap();
        assert_eq!(
            (after.mtime_ns, after.atime_ns, after.ctime_ns),
            (stat.mtime_ns, stat.atime_ns, stat.ctime_ns)
        );
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}
