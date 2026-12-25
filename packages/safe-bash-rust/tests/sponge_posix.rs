use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn sponge_option_ordering_respects_posixly_correct_presence() {
    for posix in [Some(""), Some("1"), None] {
        for args in ["a -a", "-a a"] {
            let fs = Arc::new(MemoryVfs::new().fuse());
            let mut shell = Shell::new(
                fs.clone(),
                ShellOptions {
                    cwd: Some("/".into()),
                    mode: BackendMode::NativeOnly,
                    env: posix
                        .map(|value| ("POSIXLY_CORRECT".into(), value.into()))
                        .into_iter()
                        .collect(),
                },
            );
            run_fuse_future(write_fuse_file(&*fs, b"/a", b"OLD", &Default::default())).unwrap();
            let result = shell.exec(&format!("printf NEW | sponge {args}")).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "", ""),
                "POSIXLY_CORRECT={posix:?}, sponge {args}"
            );
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                run_fuse_future(read_fuse_file(&*fs, b"/a", &Default::default())).unwrap(),
                if posix.is_some() && args == "a -a" {
                    b"NEW".as_slice()
                } else {
                    b"OLDNEW".as_slice()
                },
                "POSIXLY_CORRECT={posix:?}, sponge {args}"
            );
        }
    }
}
