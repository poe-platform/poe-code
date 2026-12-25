use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> (MemoryVfs, Shell) {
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
        .exec("mkdir r; printf a > r/a; printf zzzz > r/z; printf mm > r/m")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    (fs, shell)
}

#[test]
fn invalid_depth_matches_recorded_status_before_listing_or_writing() {
    let (fs, mut shell) = shell();
    let before = fs.export_entries().unwrap();
    for flags in [
        "-L 0 -J r",
        "-L0 -J r",
        "-L -1 r",
        "-L abc r",
        "-L '' r",
        "-L0 -L1 r",
        "-o listing -L0 r",
        "-L0 missing",
        "-L+2 r",
        "-aL+2 r",
        "-L+2 -L1 r",
        "-o listing -L+2 r",
        "-L+2 missing",
    ] {
        let result = shell
            .exec(&format!("LC_ALL=C TZ=UTC0 tree {flags}"))
            .unwrap();
        // Recorded tree 2.2.1: invalid depth exits 1 with empty stdout.
        assert_eq!(result.exit_code, 1, "{flags}");
        assert_eq!(result.stdout, "", "{flags}");
        assert!(result.stderr.contains("-L must be between 1 and"));
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before, "{flags}");
    }
    for flags in ["--unsupported r", "-L"] {
        let result = shell.exec(&format!("tree {flags}")).unwrap();
        assert_eq!(result.exit_code, 2, "{flags}");
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn valid_depths_preserve_recorded_neighboring_output() {
    let (_, mut shell) = shell();
    assert_eq!(
        shell
            .exec("mkdir -p nested/dir; printf a > nested/dir/file")
            .unwrap()
            .exit_code,
        0
    );
    for (flags, stdout) in [
        ("-L1", "nested\n`-- dir\n\n2 directories, 0 files\n"),
        ("-L +1", "nested\n`-- dir\n\n2 directories, 0 files\n"),
        ("-aL +1", "nested\n`-- dir\n\n2 directories, 0 files\n"),
        (
            "-L2",
            "nested\n`-- dir\n    `-- file\n\n2 directories, 1 file\n",
        ),
        (
            "-L 2",
            "nested\n`-- dir\n    `-- file\n\n2 directories, 1 file\n",
        ),
        (
            "-L +2",
            "nested\n`-- dir\n    `-- file\n\n2 directories, 1 file\n",
        ),
    ] {
        let result = shell
            .exec(&format!("LC_ALL=C TZ=UTC0 tree {flags} nested"))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, stdout, "{flags}");
        assert!(!result.used_typescript_bridge);
    }
}
