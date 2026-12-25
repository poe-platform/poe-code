use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, stat_fuse_path};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn cp_mode_preservation_follows_option_order() {
    // Recorded GNU cp behavior: disabling mode preservation retains an existing
    // destination's mode; selecting preservation again copies the source mode.
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for preserve in ["--preserve=mode", "--preserve", "-p", "--archive", "-a"] {
        for (flags, mode) in [
            (preserve.to_owned(), 0o751),
            (format!("{preserve} --no-preserve=mode"), 0o600),
            (format!("--no-preserve=mode {preserve}"), 0o751),
        ] {
            let setup = shell
                .exec("printf a > a; chmod 751 a; printf b > b; chmod 600 b")
                .unwrap();
            assert_eq!(setup.exit_code, 0, "{setup:?}");
            let result = shell.exec(&format!("cp {flags} a b")).unwrap();
            assert_eq!(result.exit_code, 0, "{flags}: {result:?}");
            assert!(result.stdout.is_empty() && result.stderr.is_empty());
            assert!(!result.used_typescript_bridge);
            for (path, expected_mode) in [(b"/a", 0o751), (b"/b", mode)] {
                assert_eq!(
                    run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default()))
                        .unwrap(),
                    b"a",
                    "{flags}"
                );
                assert_eq!(
                    stat_fuse_path(fs.as_ref(), path, &Default::default())
                        .unwrap()
                        .metadata
                        .mode
                        & 0o7777,
                    expected_mode,
                    "{flags}"
                );
            }
        }
    }
}
