use safe_bash_rust::vfs::fuse::{FuseAccess, FuseFileSystem, FuseOpenOptions};
use safe_bash_rust::vfs::fuse_runtime::{
    open_fuse_file, read_fuse_file, run_fuse_future, stat_fuse_path,
};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn touch_calendar_timestamps_follow_the_shell_timezone() {
    // Recorded UTC epochs for local 2024-{01,07}-02 12:04:06.
    for (zone, epochs) in [
        ("", [1_704_197_046, 1_719_921_846]),
        ("UTC", [1_704_197_046, 1_719_921_846]),
        ("America/Chicago", [1_704_218_646, 1_719_939_846]),
        ("Asia/Kathmandu", [1_704_176_346, 1_719_901_146]),
        ("Pacific/Chatham", [1_704_147_546, 1_719_875_946]),
        ("UTC-05:45", [1_704_176_346, 1_719_901_146]),
        ("UTC+05:45", [1_704_217_746, 1_719_942_546]),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let setup = format!(
            "export TZ='{zone}'; printf original > target; chmod 640 target; ln target alias"
        );
        assert_eq!(shell.exec(&setup).unwrap().exit_code, 0);
        let before = stat_fuse_path(fs.as_ref(), b"/target", &Default::default()).unwrap();
        let mut reader = run_fuse_future(open_fuse_file(
            fs.as_ref(),
            b"/target",
            &FuseOpenOptions {
                access: FuseAccess::Read,
                synchronization: None,
                write_operation: None,
                special: None,
            },
            &Default::default(),
        ))
        .unwrap();
        for (month, epoch) in ["01", "07"].into_iter().zip(epochs) {
            for option in [
                format!("-d '2024-{month}-02 12:04:06'"),
                format!("-t 2024{month}021204.06"),
                format!("--date='2024-{month}-02 12:04:06'"),
                format!("-d'2024-{month}-02 12:04:06'"),
                format!("-t2024{month}021204.06"),
                format!("-d 2024{month}021204.06"),
            ] {
                let command = format!("touch {option} target");
                let result = shell.exec(&command).unwrap();
                assert_eq!(result.exit_code, 0, "{zone}: {command}: {result:?}");
                assert_eq!(result.stderr, "");
                assert!(!result.used_typescript_bridge);
                for path in [b"/target".as_slice(), b"/alias"] {
                    let stat = stat_fuse_path(fs.as_ref(), path, &Default::default()).unwrap();
                    let expected = Some(i128::from(epoch) * 1_000_000_000);
                    assert_eq!(stat.atime_ns, expected, "{zone}: {command}");
                    assert_eq!(stat.mtime_ns, expected, "{zone}: {command}");
                    assert_eq!(stat.metadata.identity, before.metadata.identity);
                    assert_eq!(stat.metadata.mode, before.metadata.mode);
                    assert_eq!(stat.metadata.nlink, Some(2));
                }
                for path in [b"/target".as_slice(), b"/alias"] {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default()))
                            .unwrap(),
                        b"original"
                    );
                }
            }
        }
        let result = shell
            .exec("touch -a -d @1797138000.0025 target; touch -m -d @-0.0015 target; touch -r target copy")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{zone}: {result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        for path in [b"/target".as_slice(), b"/alias", b"/copy"] {
            let stat = stat_fuse_path(fs.as_ref(), path, &Default::default()).unwrap();
            assert_eq!(stat.atime_ns, Some(1_797_138_000_002_500_000), "{zone}");
            assert_eq!(stat.mtime_ns, Some(-1_500_000), "{zone}");
        }
        assert_eq!(
            fs.read(reader.path.entry.ino, reader.fh, 0, 8, &Default::default())
                .unwrap(),
            b"original"
        );
        reader.release(&Default::default()).unwrap();
    }
}
