use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, symlink_fuse_path, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell(posix: Option<&str>) -> Shell {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/a",
        b"hello\n",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(&*fs, b"a", b"/link", &Default::default())).unwrap();
    Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            env: posix
                .map(|value| ("POSIXLY_CORRECT".into(), value.into()))
                .into_iter()
                .collect(),
        },
    )
}

#[test]
fn file_posixly_correct_defaults_to_following_links_and_flags_override_in_order() {
    // Recorded file/libmagic 5.45 results for a symlink to "hello\n".
    const TARGET: &str = "text/plain; charset=us-ascii\n";
    const LINK: &str = "inode/symlink; charset=binary\n";
    for posix in [None, Some(""), Some("1")] {
        let mut shell = shell(posix);
        for (flags, expected) in [
            ("", if posix.is_some() { TARGET } else { LINK }),
            ("-h", LINK),
            ("-L", TARGET),
            ("-h -L", TARGET),
            ("-L -h", LINK),
            ("-hL", TARGET),
            ("-Lh", LINK),
            ("--no-dereference", LINK),
            ("--dereference", TARGET),
            ("--no-dereference --dereference", TARGET),
            ("--dereference --no-dereference", LINK),
        ] {
            let result = shell.exec(&format!("file -bi {flags} link")).unwrap();
            let context = format!("POSIXLY_CORRECT={posix:?}, flags={flags}: {result:?}");
            assert_eq!(result.exit_code, 0, "{context}");
            assert_eq!(result.stdout, expected, "{context}");
            assert_eq!(result.stderr, "", "{context}");
            assert!(!result.used_typescript_bridge, "{context}");
        }
    }
}

#[test]
fn file_observes_command_local_posixly_correct_without_leaking_it() {
    let mut shell = shell(None);
    for value in ["", "1"] {
        let result = shell
            .exec(&format!(
                "POSIXLY_CORRECT='{value}' file -bi link; file -bi link"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(
            result.stdout,
            "text/plain; charset=us-ascii\ninode/symlink; charset=binary\n"
        );
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}
