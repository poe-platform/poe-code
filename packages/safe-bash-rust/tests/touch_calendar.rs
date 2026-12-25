use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, stat_fuse_path};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn touch_rejects_impossible_days_without_mutating_files() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("printf original > target; touch -a -d @946684800 target; touch -m -d @1704164645 target")
            .unwrap()
            .exit_code,
        0
    );
    // Non-leap February, century exceptions, leap-year February overflow,
    // and each 30-day month. Include all three accepted timestamp lengths.
    for stamp in [
        "200102290304",
        "190002290304",
        "210002290304",
        "200002300304",
        "200104310304",
        "200106310304",
        "200109310304",
        "200111310304",
        "0102290304",
        "04310304",
    ] {
        let command = format!("touch -t {stamp} target newfile");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 1, "{command}: {result:?}");
        assert!(result.stderr.contains("invalid date format"), "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
        let stat = stat_fuse_path(fs.as_ref(), b"/target", &Default::default()).unwrap();
        assert_eq!(stat.atime_ns, Some(946_684_800_000_000_000), "{command}");
        assert_eq!(stat.mtime_ns, Some(1_704_164_645_000_000_000), "{command}");
        assert!(stat_fuse_path(fs.as_ref(), b"/newfile", &Default::default()).is_err());
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(fs.as_ref(), b"/target", &Default::default())).unwrap(),
        b"original"
    );
}

#[test]
fn touch_accepts_leap_days_month_ends_and_leap_seconds() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (stamp, seconds) in [
        ("200002290304", 951_793_440_i128),
        ("0002290304", 951_793_440),
        ("200402290304", 1_078_023_840),
        ("200104300304", 988_599_840),
        ("200101310304", 980_910_240),
        ("200104302359.60", 988_675_200),
        ("200002292359.60", 951_868_800),
    ] {
        let command = format!("TZ=UTC touch -t {stamp} target");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        let stat = stat_fuse_path(fs.as_ref(), b"/target", &Default::default()).unwrap();
        assert_eq!(stat.atime_ns, Some(seconds * 1_000_000_000), "{command}");
        assert_eq!(stat.mtime_ns, stat.atime_ns, "{command}");
    }
}
