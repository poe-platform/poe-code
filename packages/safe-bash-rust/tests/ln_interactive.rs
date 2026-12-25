use safe_bash_rust::vfs::fuse_runtime::{
    read_fuse_file, run_fuse_future, stat_fuse_path, write_fuse_file,
};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn ln_interactive_preserves_c_locale_reply_prefixes_and_force_order() {
    // Recorded GNU coreutils 9.7 expectations in LC_ALL=C.
    for (answer, accepted) in [
        ("y\n", true),
        ("Y\n", true),
        ("n\n", false),
        ("", false),
        ("\n", false),
        (" y\n", false),
        (" Y es\n", false),
        ("\ty\n", false),
        ("\ry\n", false),
        ("\u{feff}y\n", false),
    ] {
        for (option, interactive) in [
            ("-i", true),
            ("--interactive", true),
            ("-fi", true),
            ("--force --interactive", true),
            ("-if", false),
            ("--interactive --force", false),
        ] {
            let storage = MemoryVfs::new();
            let fs = Arc::new(storage.fuse());
            for (path, bytes) in [
                (b"/source".as_slice(), b"SOURCE\n".as_slice()),
                (b"/dest", b"DEST\n"),
                (b"/reply", answer.as_bytes()),
            ] {
                run_fuse_future(write_fuse_file(
                    fs.as_ref(),
                    path,
                    bytes,
                    &Default::default(),
                ))
                .unwrap();
            }
            let source = stat_fuse_path(fs.as_ref(), b"/source", &Default::default()).unwrap();
            let dest = stat_fuse_path(fs.as_ref(), b"/dest", &Default::default()).unwrap();
            assert_ne!(source.metadata.identity, dest.metadata.identity);
            let mut shell = Shell::new(
                fs.clone(),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            shell.set_env("LC_ALL", "C");
            let result = shell
                .exec(&format!("ln {option} source dest < reply"))
                .unwrap();
            let replaced = accepted || !interactive;
            assert_eq!(
                result.exit_code,
                if replaced { 0 } else { 1 },
                "{option}, {answer:?}: {result:?}"
            );
            assert_eq!(result.stdout, "");
            assert_eq!(
                result.stderr,
                if interactive {
                    "ln: replace 'dest'? "
                } else {
                    ""
                }
            );
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                &stat_fuse_path(fs.as_ref(), b"/dest", &Default::default())
                    .unwrap()
                    .metadata
                    .identity,
                if replaced {
                    &source.metadata.identity
                } else {
                    &dest.metadata.identity
                }
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(fs.as_ref(), b"/dest", &Default::default()))
                    .unwrap(),
                if replaced {
                    b"SOURCE\n".as_slice()
                } else {
                    b"DEST\n"
                }
            );
            assert_eq!(
                stat_fuse_path(fs.as_ref(), b"/source", &Default::default())
                    .unwrap()
                    .metadata
                    .identity,
                source.metadata.identity
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(fs.as_ref(), b"/source", &Default::default()))
                    .unwrap(),
                b"SOURCE\n"
            );
        }
    }
}
