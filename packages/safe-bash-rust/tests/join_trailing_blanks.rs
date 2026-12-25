use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn join_trailing_blanks_match_recorded_gnu_9_7_results() {
    // GNU coreutils 9.7, LC_ALL=C: blank splitting discards trailing blanks,
    // while an explicit delimiter retains empty fields. No reference process runs here.
    for (options, left, right, expected) in [
        ("-z", "k A \0", "k X\0", "k A X\0"),
        ("-z", "k A  \0", "k X\0", "k A X\0"),
        ("-z", "k A\t\0", "k X\0", "k A X\0"),
        ("-z", "k A\n\0", "k X\0", "k A X\0"),
        ("-z", "k \0", "k X\0", "k X\0"),
        ("-z", "k A\0", "k X\0", "k A X\0"),
        ("-z", "k A\0", "k X \0", "k A X\0"),
        ("-z -o auto", "k A \0", "k X \0", "k A X\0"),
        ("", "k A \n", "k X\n", "k A X\n"),
        ("-t ' '", "k A \n", "k X\n", "k A NA X\n"),
        ("-z -t ' '", "k A \0", "k X\0", "k A NA X\0"),
        ("-z -t ':'", "k:A:\0", "k:X\0", "k:A:NA:X\0"),
    ] {
        let fs = MemoryVfs::new();
        for (path, contents) in [(b"/a", left), (b"/b", right)] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                contents.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
        }
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC0".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        let result = shell.exec(&format!("join {options} -e NA a b")).unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "options={options}, left={left:?}, right={right:?}"
        );
    }
}
