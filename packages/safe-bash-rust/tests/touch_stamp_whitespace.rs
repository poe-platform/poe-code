use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, stat_fuse_path};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn touch_rejects_stamp_whitespace_without_mutating_files() {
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
            .exec("printf abc > target; touch -d @42 target")
            .unwrap()
            .exit_code,
        0
    );
    // Recorded GNU coreutils 9.10 (Debian 9.10-1), LC_ALL=C, TZ=UTC:
    // leading/trailing spaces return 1 and retain mtime_ns = 42000000000.
    // Exercise other surrounding whitespace and attached arguments too.
    for stamp in [
        " 200001020304",
        "200001020304 ",
        "\t200001020304",
        "200001020304\n",
        " 200001020304.05 ",
    ] {
        for separator in [" ", ""] {
            let command = format!("TZ=UTC touch -t{separator}'{stamp}' target newfile");
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 1, "{command:?}: {result:?}");
            assert_eq!(
                result.stderr,
                format!("touch: invalid date format '{stamp}'\n")
            );
            assert_eq!(result.stdout, "");
            assert!(!result.used_typescript_bridge);
            let stat = stat_fuse_path(fs.as_ref(), b"/target", &Default::default()).unwrap();
            assert_eq!(stat.atime_ns, Some(42_000_000_000), "{command:?}");
            assert_eq!(stat.mtime_ns, Some(42_000_000_000), "{command:?}");
            assert!(stat_fuse_path(fs.as_ref(), b"/newfile", &Default::default()).is_err());
        }
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(fs.as_ref(), b"/target", &Default::default())).unwrap(),
        b"abc"
    );
}

#[test]
fn touch_preserves_compact_stamps_and_date_whitespace() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (options, seconds) in [
        ("-t 200001020304", 946_782_240_i128),
        ("-t200001020304.05", 946_782_245),
        ("-t 0001020304", 946_782_240),
        ("-d ' 2000-01-02 03:04:05 '", 946_782_245),
        ("-d ' @42 '", 42),
        ("-d ' 200001020304 '", 946_782_240),
    ] {
        let command = format!("TZ=UTC touch {options} target");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
        let stat = stat_fuse_path(fs.as_ref(), b"/target", &Default::default()).unwrap();
        assert_eq!(stat.atime_ns, Some(seconds * 1_000_000_000), "{command}");
        assert_eq!(stat.mtime_ns, stat.atime_ns, "{command}");
    }
}
