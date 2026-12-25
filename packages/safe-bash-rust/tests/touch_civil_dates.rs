use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, stat_fuse_path};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn touch_accepts_pre_epoch_civil_dates_without_losing_negative_nanoseconds() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("printf abc > target").unwrap().exit_code, 0);
    for (date, expected) in [
        // Recorded GNU coreutils 9.10 result, LC_ALL=C and TZ=UTC.
        ("1969-12-31 23:59:59", Some(-1_000_000_000_i128)),
        ("1970-01-01 00:00:00", Some(0)),
        ("@-1.000000001", Some(-1_000_000_001)),
        ("@-0.000000001", Some(-1)),
        ("1969-02-29 23:59:59", None),
        ("1969-12-32 23:59:59", None),
    ] {
        assert_eq!(shell.exec("touch -d @42 target").unwrap().exit_code, 0);
        let command = format!("LC_ALL=C TZ=UTC touch -d '{date}' target newfile");
        let result = shell.exec(&command).unwrap();
        assert_eq!(
            result.exit_code,
            i32::from(expected.is_none()),
            "{command}: {result:?}"
        );
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
        let stat = stat_fuse_path(fs.as_ref(), b"/target", &Default::default()).unwrap();
        assert_eq!(
            stat.atime_ns,
            Some(expected.unwrap_or(42_000_000_000)),
            "{command}"
        );
        assert_eq!(stat.mtime_ns, stat.atime_ns, "{command}");
        if let Some(expected) = expected {
            assert_eq!(result.stderr, "");
            let stat = stat_fuse_path(fs.as_ref(), b"/newfile", &Default::default()).unwrap();
            assert_eq!(stat.atime_ns, Some(expected), "{command}");
            assert_eq!(stat.mtime_ns, Some(expected), "{command}");
            assert_eq!(shell.exec("rm newfile").unwrap().exit_code, 0);
        } else {
            assert!(result.stderr.contains("invalid date"), "{result:?}");
            assert!(stat_fuse_path(fs.as_ref(), b"/newfile", &Default::default()).is_err());
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(fs.as_ref(), b"/target", &Default::default())).unwrap(),
            b"abc",
            "{command}"
        );
    }
}
