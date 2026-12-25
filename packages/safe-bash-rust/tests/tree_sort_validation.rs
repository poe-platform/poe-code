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
fn unknown_sort_matches_recorded_rejection_before_listing_or_writing() {
    let (fs, mut shell) = shell();
    let before = fs.export_entries().unwrap();
    for flags in [
        "--sort=unknown -J r",
        "--sort unknown -J r",
        "--sort=unknown --sort=name r",
        "--sort=unknown -U r",
        "--sort=name --sort=unknown r",
        "-o listing --sort=unknown r",
        "--sort=unknown missing",
    ] {
        let result = shell
            .exec(&format!("LC_ALL=C TZ=UTC0 tree {flags}"))
            .unwrap();
        // Recorded tree 2.2.1 rejection: the choices are stdout, not stderr.
        assert_eq!(result.exit_code, 1, "{flags}");
        assert_eq!(
            result.stdout, "name,version,size,mtime,ctime,none\n",
            "{flags}"
        );
        assert_eq!(
            result.stderr, "tree: Sort type 'unknown' not valid, should be one of: ",
            "{flags}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before, "{flags}");
    }
}

#[test]
fn missing_sort_and_unimplemented_ctime_are_rejected() {
    let (fs, mut shell) = shell();
    let before = fs.export_entries().unwrap();
    for (flags, code, stderr) in [
        ("--sort", 1, "tree: Missing argument to --sort\n"),
        ("--sort=", 1, "tree: Missing argument to --sort=\n"),
        ("--sort ''", 1, "tree: Missing argument to --sort\n"),
        ("--sort=ctime r", 2, "tree: unsupported sort mode: ctime\n"),
    ] {
        let result = shell.exec(&format!("tree {flags}")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (code, stderr),
            "{flags}"
        );
        assert_eq!(result.stdout, "", "{flags}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before, "{flags}");
    }
}

#[test]
fn supported_sort_modes_preserve_recorded_neighboring_orders() {
    let (fs, mut shell) = shell();
    let before = fs.export_entries().unwrap();
    for (flags, expected) in [
        (
            "--sort=name",
            "r\n|-- a\n|-- m\n`-- z\n\n1 directory, 3 files\n",
        ),
        (
            "--sort=NaMe",
            "r\n|-- a\n|-- m\n`-- z\n\n1 directory, 3 files\n",
        ),
        (
            "--sort version",
            "r\n|-- a\n|-- m\n`-- z\n\n1 directory, 3 files\n",
        ),
        (
            "--sort=size",
            "r\n|-- z\n|-- m\n`-- a\n\n1 directory, 3 files\n",
        ),
        (
            "--sort=SiZe",
            "r\n|-- z\n|-- m\n`-- a\n\n1 directory, 3 files\n",
        ),
    ] {
        let result = shell
            .exec(&format!("LC_ALL=C TZ=UTC0 tree {flags} r"))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{flags}"
        );
        assert_eq!(result.stdout, expected, "{flags}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before, "{flags}");
    }
}
