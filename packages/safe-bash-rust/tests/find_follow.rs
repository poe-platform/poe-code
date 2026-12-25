use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::run_fuse_future;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn find_follow_applies_to_all_traversal_even_when_short_circuited() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell.exec(
        "mkdir -p /work/tree /work/target; cd /work; touch target/file; ln -s ../target tree/nested; ln -s ../target/file tree/file; ln -s missing tree/broken; ln -s tree root",
    ).unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));

    // Compact GNU findutils 4.9.0 expectations; no host filesystem or reference process.
    for (command, expected) in [
        ("find tree -follow -type l", "tree/broken\n"),
        ("find tree -type l -follow", "tree/broken\n"),
        (
            "find tree \\( -true -o -follow \\) -type l",
            "tree/broken\n",
        ),
        ("find tree ! -follow -o -type l", "tree/broken\n"),
        ("find root -follow -type l -print0", "root/broken\0"),
        ("find root -follow -type f", "root/file\nroot/nested/file\n"),
        (
            "find tree -follow \\( -name nested -prune \\) -o \\( -type f -print \\)",
            "tree/file\n",
        ),
        ("find tree -follow -type f -print -quit", "tree/file\n"),
        ("find -L tree -type l", "tree/broken\n"),
        ("find tree -type l", "tree/broken\ntree/file\ntree/nested\n"),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{command}",
        );
        assert!(!result.used_typescript_bridge);
    }
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}

#[test]
fn find_follow_only_changes_later_reference_metadata() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell.exec(
        "mkdir /work; cd /work; touch -d @100 target; touch -d @200 candidate; ln -s target reference; ln -s missing broken",
    ).unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));

    for (command, expected) in [
        ("find candidate -newer reference -follow", ""),
        ("find candidate -follow -newer reference", "candidate\n"),
        (
            "find candidate \\( -newer reference -print \\) , \\( -follow -newer reference -print \\)",
            "candidate\n",
        ),
        (
            "find candidate -newer reference -o \\( -follow -newer reference \\)",
            "candidate\n",
        ),
        ("find broken -follow ! -newer broken", "broken\n"),
        ("find -H candidate -newer reference", "candidate\n"),
        ("find -L candidate -newer reference", "candidate\n"),
        ("find -P candidate -newer reference", ""),
        ("find target -samefile reference -follow", ""),
        ("find target -follow -samefile reference", "target\n"),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{command}",
        );
        assert!(!result.used_typescript_bridge);
    }
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}

#[test]
fn find_follow_preserves_virtual_isolation_cycles_and_output_limits() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec("mkdir /tree; ln -s /etc/passwd /tree/host; ln -s /tree /tree/loop")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let result = shell.exec("find /tree -follow -type l").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (
            1,
            "/tree/host\n",
            "find: ELOOP: too many symbolic links encountered '/tree/loop'\n"
        ),
    );
    assert!(!result.used_typescript_bridge);

    let command = "find /tree -follow -name loop -prune -o -type l -print";
    shell.set_limits(ShellLimits {
        max_output_bytes: "/tree/host\n".len(),
        ..Default::default()
    });
    let result = shell.exec(command).unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "/tree/host\n", ""),
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: "/tree/host\n".len() - 1,
        ..Default::default()
    });
    assert!(shell.exec(command).unwrap_err().contains("maxOutputBytes"));
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}
