use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, stat_fuse_path};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn touch_iso_offsets_override_the_shell_timezone() {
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

    // The first case is recorded from GNU coreutils 9.10 (Debian 9.10-1),
    // LC_ALL=C, TZ=UTC. Read exact FUSE timestamps independently of stat output.
    for (date, utc_ns, local_ns) in [
        (
            "2000-01-02T03:04:05+02:00",
            946_775_045_000_000_000_i128,
            946_775_045_000_000_000_i128,
        ),
        (
            "2000-01-02T01:04:05Z",
            946_775_045_000_000_000,
            946_775_045_000_000_000,
        ),
        (
            "2000-01-02T03:04:05+0200",
            946_775_045_000_000_000,
            946_775_045_000_000_000,
        ),
        (
            "2000-01-02T03:04:05-05:30",
            946_802_045_000_000_000,
            946_802_045_000_000_000,
        ),
        (
            "2000-01-02T03:04:05.123456789+02:00",
            946_775_045_123_456_789,
            946_775_045_123_456_789,
        ),
        (
            "2000-01-02T03:04:05",
            946_782_245_000_000_000,
            946_807_445_000_000_000,
        ),
    ] {
        for (zone, expected) in [("UTC", utc_ns), ("UTC+07", local_ns)] {
            assert_eq!(shell.exec("touch -d @42 target").unwrap().exit_code, 0);
            let command = format!("TZ={zone} touch -d '{date}' target newfile");
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {result:?}");
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
            for path in [b"/target".as_slice(), b"/newfile"] {
                let stat = stat_fuse_path(fs.as_ref(), path, &Default::default()).unwrap();
                assert_eq!(stat.atime_ns, Some(expected), "{command}");
                assert_eq!(stat.mtime_ns, Some(expected), "{command}");
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(fs.as_ref(), b"/target", &Default::default()))
                    .unwrap(),
                b"abc"
            );
            assert_eq!(shell.exec("rm newfile").unwrap().exit_code, 0);
        }
    }
}
