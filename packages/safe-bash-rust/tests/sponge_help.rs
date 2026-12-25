use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn sponge_help_matches_moreutils_and_preserves_destination() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell.exec("printf OLD >a").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));

    // Recorded moreutils 0.69 help text, also used by the existing --help alias.
    for (flags, stderr) in [
        ("-ah", ""),
        ("-h", ""),
        ("-ha", ""),
        ("-aah", ""),
        ("-ahx", ""),
        ("--help", ""),
        ("-xh", "sponge: invalid option -- 'x'\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!("sponge {flags} a"),
                ExecOptions {
                    stdin: Some("NEW".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (
                0,
                "sponge [-a] <file>: soak up all input from stdin and write it to <file>\n",
                stderr
            ),
            "{flags}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/a", &Default::default())).unwrap(),
            b"OLD",
            "{flags}"
        );
    }
}

#[test]
fn sponge_help_leaves_stdin_unread() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for flags in ["-h", "-ah", "-ha", "--help"] {
        let result = shell
            .exec_with_stream(
                &format!("sponge {flags}"),
                std::iter::from_fn(|| panic!("sponge help must not consume stdin")),
            )
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{flags}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
