use safe_bash_rust::vfs::fuse::FuseAttributes;
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, setattr_fuse_path, stat_fuse_path};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn touch_relative_dates_use_each_reference_timestamp() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("touch reference target").unwrap().exit_code, 0);
    let atime = 946_684_800_123_456_789;
    let mtime = 1_704_164_645_987_654_321;
    run_fuse_future(setattr_fuse_path(
        fs.as_ref(),
        b"/reference",
        &FuseAttributes {
            atime_ns: Some(atime),
            mtime_ns: Some(mtime),
            ..Default::default()
        },
        &Default::default(),
    ))
    .unwrap();

    for (date, expected_a, expected_m) in [
        (
            "+1 day",
            atime + 86_400_000_000_000,
            mtime + 86_400_000_000_000,
        ),
        (
            "2 hours ago",
            atime - 7_200_000_000_000,
            mtime - 7_200_000_000_000,
        ),
        ("-0.000000001 seconds", atime - 1, mtime - 1),
        ("now", atime, mtime),
        ("@-0.000000001", -1, -1),
    ] {
        for options in [
            format!("-d '{date}' -r reference"),
            format!("-r reference -d '{date}'"),
            format!("--date='{date}' --reference=reference"),
            format!("-rreference -d'{date}'"),
        ] {
            for flag in ["", "-a", "-m", "-am"] {
                run_fuse_future(setattr_fuse_path(
                    fs.as_ref(),
                    b"/target",
                    &FuseAttributes {
                        atime_ns: Some(11),
                        mtime_ns: Some(22),
                        ..Default::default()
                    },
                    &Default::default(),
                ))
                .unwrap();
                let command = format!("touch {flag} {options} target newfile");
                let result = shell.exec(&command).unwrap();
                assert_eq!(result.exit_code, 0, "{command}: {result:?}");
                assert_eq!(result.stderr, "", "{command}");
                assert!(!result.used_typescript_bridge);
                for path in [b"/target".as_slice(), b"/newfile"] {
                    let stat = stat_fuse_path(fs.as_ref(), path, &Default::default()).unwrap();
                    if flag != "-m" {
                        assert_eq!(stat.atime_ns, Some(expected_a), "{command}");
                    } else if path == b"/target" {
                        assert_eq!(stat.atime_ns, Some(11), "{command}");
                    }
                    if flag != "-a" {
                        assert_eq!(stat.mtime_ns, Some(expected_m), "{command}");
                    } else if path == b"/target" {
                        assert_eq!(stat.mtime_ns, Some(22), "{command}");
                    }
                }
                assert_eq!(shell.exec("rm newfile").unwrap().exit_code, 0);
            }
        }
    }
    let reference = stat_fuse_path(fs.as_ref(), b"/reference", &Default::default()).unwrap();
    assert_eq!(reference.atime_ns, Some(atime));
    assert_eq!(reference.mtime_ns, Some(mtime));
}

#[test]
fn touch_reference_date_errors_do_not_modify_targets() {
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
            .exec("touch -d @-0.000000001 reference target")
            .unwrap()
            .exit_code,
        0
    );
    for options in [
        "-r reference -d nonsense",
        "-r missing -d '+1 day'",
        "-r reference -d '+1 day' -t 202401010000",
    ] {
        let command = format!("touch {options} target newfile");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 1, "{command}: {result:?}");
        assert!(!result.used_typescript_bridge);
        let target = stat_fuse_path(fs.as_ref(), b"/target", &Default::default()).unwrap();
        assert_eq!(target.atime_ns, Some(-1));
        assert_eq!(target.mtime_ns, Some(-1));
        assert!(stat_fuse_path(fs.as_ref(), b"/newfile", &Default::default()).is_err());
    }
    let result = shell
        .exec("touch -r reference -d '+0.000000002 seconds' target")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let target = stat_fuse_path(fs.as_ref(), b"/target", &Default::default()).unwrap();
    assert_eq!(target.atime_ns, Some(1));
    assert_eq!(target.mtime_ns, Some(1));
    let result = shell
        .exec("touch -c -r reference -d '+1 day' absent")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(stat_fuse_path(fs.as_ref(), b"/absent", &Default::default()).is_err());
}
