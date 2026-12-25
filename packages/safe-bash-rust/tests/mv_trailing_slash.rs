use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn fixture() -> Shell {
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
        .exec("mkdir target; printf KEEP > target/f; ln -s target link")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    shell
}

#[test]
fn mv_trailing_slash_symlink_preserves_source_destination_and_backups() {
    // Recorded GNU 9.7 behavior: ENOTDIR, with the complete tree unchanged.
    for (setup, options, destination) in [
        (":", "", "new"),
        ("mkdir dest", "", "dest"),
        ("mkdir dest", "-T", "dest"),
        ("printf OLD > dest", "-T", "dest"),
        ("mkdir dest dest~; printf BACKUP > dest~/f", "-bT", "dest"),
        (
            "mkdir -p dest/link dest/link~; printf BACKUP > dest/link~/f",
            "-b",
            "dest",
        ),
    ] {
        for source in ["link/", "link///"] {
            let mut shell = fixture();
            let result = shell.exec(setup).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            let before = shell
                .exec("find . -print; readlink link; cat target/f; cat dest~/f dest/link~/f dest")
                .unwrap();
            let command = format!("mv {options} {source} {destination}");
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 1, "{command}: {result:?}");
            assert!(result.stderr.contains("ENOTDIR:"), "{command}: {result:?}");
            assert_eq!(result.stdout, "", "{command}");
            let after = shell
                .exec("find . -print; readlink link; cat target/f; cat dest~/f dest/link~/f dest")
                .unwrap();
            assert_eq!(after.stdout, before.stdout, "{command}");
            assert_eq!(after.stderr, before.stderr, "{command}");
        }
    }
}

#[test]
fn mv_trailing_slash_controls_preserve_normal_moves() {
    for (command, inspection, expected) in [
        ("mv link new", "readlink new; cat target/f", "target\nKEEP"),
        ("mv target/ new", "cat new/f; readlink link", "KEEPtarget\n"),
        (
            "mv target/// new",
            "cat new/f; readlink link",
            "KEEPtarget\n",
        ),
    ] {
        let mut shell = fixture();
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stderr, "", "{command}");
        let result = shell.exec(inspection).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, expected, "{command}");
    }
}
