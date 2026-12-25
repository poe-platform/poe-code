use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::run_fuse_future;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn find_newermt_compares_literal_dates_in_the_shell_timezone() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell.exec("mkdir tree; touch -d @1797984000 tree/a.txt; touch -d @1797984000.000000001 tree/B.TXT; ln -s /etc/passwd tree/host").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));

    // Compact GNU findutils expectations: strictly newer, including nanoseconds.
    // All files and timestamps live in MemoryVfs; no reference processes are run.
    for (command, expected) in [
        (
            "TZ=UTC find tree/a.txt tree/B.TXT -newermt 2026-12-23",
            "tree/B.TXT\n",
        ),
        (
            "TZ=America/New_York find tree/a.txt tree/B.TXT -newermt 2026-12-23",
            "",
        ),
        (
            "TZ=Asia/Kathmandu find tree/a.txt tree/B.TXT -newermt 2026-12-23",
            "tree/a.txt\ntree/B.TXT\n",
        ),
        (
            "TZ=America/New_York find tree/a.txt tree/B.TXT -newermt '2026-12-23 00:00 UTC'",
            "tree/B.TXT\n",
        ),
        (
            "find tree/a.txt tree/B.TXT -newermt '2026-12-23 00:00:00.000000001 UTC'",
            "",
        ),
        (
            "TZ=UTC find tree -maxdepth 1 -type f -newermt 2026-12-23 -print0",
            "tree/B.TXT\0",
        ),
        (
            "TZ=UTC find tree/a.txt tree/B.TXT ! -newermt 2026-12-23 -printf '%f\\n'",
            "a.txt\n",
        ),
        (
            "TZ=UTC find tree/a.txt tree/B.TXT -newermt 2026-12-23 -exec printf '%s\\n' {} \\;",
            "tree/B.TXT\n",
        ),
        (
            "TZ=UTC find tree/a.txt tree/B.TXT -newermt 2026-12-23 -o -print",
            "tree/a.txt\n",
        ),
        (
            "TZ=UTC find tree/a.txt tree/B.TXT -newermt 2026-12-23 -a -print -quit",
            "tree/B.TXT\n",
        ),
        (
            "TZ=UTC find tree/a.txt tree/B.TXT -false -a -newermt 2026-12-23 -delete",
            "",
        ),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
    }
    let result = shell.exec("find -L tree/host -type l -newermt @0").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "tree/host\n", "")
    );
    assert!(!result.used_typescript_bridge);

    for input in [
        "not-a-date",
        "/etc/passwd",
        "2026-02-30",
        "2024-03-10 02:30",
    ] {
        let result = shell
            .exec(&format!(
                "TZ=America/New_York find tree -false -a -newermt '{input}' -delete"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{input}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            format!("find: I cannot figure out how to interpret '{input}' as a date or time\n")
        );
    }
    let missing = shell.exec("find tree -newermt").unwrap();
    assert_eq!(missing.exit_code, 2);
    assert_eq!(missing.stderr, "find: -newermt requires an argument\n");
    let command = "TZ=UTC find tree/a.txt tree/B.TXT -newermt 2026-12-23";
    shell.set_limits(ShellLimits {
        max_output_bytes: "tree/B.TXT\n".len(),
        ..Default::default()
    });
    assert_eq!(shell.exec(command).unwrap().stdout, "tree/B.TXT\n");
    shell.set_limits(ShellLimits {
        max_output_bytes: "tree/B.TXT\n".len() - 1,
        ..Default::default()
    });
    assert!(shell.exec(command).unwrap_err().contains("maxOutputBytes"));
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}

#[test]
fn find_newermt_preserves_negative_epoch_and_summer_time_boundaries() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (epoch, cutoff, expected) in [
        ("-0.000000001", "@-0.000000001", ""),
        ("-0.000000001", "@-0.000000002", "file\n"),
        ("1720152000.000000001", "2024-07-05", "file\n"),
        ("1720152000", "2024-07-05", ""),
        ("1720152000", "2024-07-05 00:00 -0400", ""),
        ("1720152000", "2024-07-05 00:00 UTC", "file\n"),
        ("1720152000", "2024-07-04 00:00 UTC +1 day", "file\n"),
    ] {
        let setup = shell.exec(&format!("touch -d @{epoch} file")).unwrap();
        assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
        let command = format!("TZ=America/New_York find file -newermt '{cutoff}'");
        let result = shell.exec(&command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
    }
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}
