use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn native_diff3_script_status_and_bytes_match_gnu() {
    // Recorded GNU diffutils 3.10 results. Source line endings are preserved;
    // ed commands and conflict markers use LF. No external tools run here.
    for newline in ["\n", "\r\n"] {
        let replacement = format!("1c\ntheirs{newline}.\n");
        for (inputs, cases) in [
            (
                ["ours", "base", "theirs"],
                [
                    (
                        "-E",
                        1,
                        format!("1a\n=======\ntheirs{newline}>>>>>>> c\n.\n0a\n<<<<<<< a\n.\n"),
                    ),
                    (
                        "-A",
                        1,
                        format!(
                            "1a\n||||||| b\nbase{newline}=======\ntheirs{newline}>>>>>>> c\n.\n0a\n<<<<<<< a\n.\n"
                        ),
                    ),
                    ("-e", 0, replacement.clone()),
                    ("-x", 0, replacement.clone()),
                    ("-3", 0, String::new()),
                    (
                        "-m",
                        1,
                        format!(
                            "<<<<<<< a\nours{newline}||||||| b\nbase{newline}=======\ntheirs{newline}>>>>>>> c\n"
                        ),
                    ),
                ],
            ),
            (
                ["base", "base", "theirs"],
                [
                    ("-E", 0, replacement.clone()),
                    ("-A", 0, replacement.clone()),
                    ("-e", 0, replacement.clone()),
                    ("-x", 0, String::new()),
                    ("-3", 0, replacement.clone()),
                    ("-m", 0, format!("theirs{newline}")),
                ],
            ),
            (
                ["base", "base", "base"],
                [
                    ("-E", 0, String::new()),
                    ("-A", 0, String::new()),
                    ("-e", 0, String::new()),
                    ("-x", 0, String::new()),
                    ("-3", 0, String::new()),
                    ("-m", 0, format!("base{newline}")),
                ],
            ),
        ] {
            let fs = MemoryVfs::new().fuse();
            for (path, input) in [b"/a", b"/b", b"/c"].into_iter().zip(inputs) {
                run_fuse_future(write_fuse_file(
                    &fs,
                    path,
                    format!("{input}{newline}").as_bytes(),
                    &Default::default(),
                ))
                .unwrap();
            }
            let mut shell = Shell::new(
                Arc::new(fs),
                ShellOptions {
                    cwd: Some("/".into()),
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            for (flag, status, stdout) in cases {
                let result = shell.exec(&format!("diff3 {flag} a b c")).unwrap();
                assert!(!result.used_typescript_bridge);
                assert_eq!(
                    result.stdout.as_bytes(),
                    stdout.as_bytes(),
                    "{flag} {inputs:?} {newline:?}"
                );
                assert_eq!(result.stderr, "", "{flag} {inputs:?} {newline:?}");
                assert_eq!(result.exit_code, status, "{flag} {inputs:?} {newline:?}");
            }
        }
    }
}
