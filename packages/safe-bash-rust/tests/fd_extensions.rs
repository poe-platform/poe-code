use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn extension_filters_strip_all_leading_dots() {
    let fs = MemoryVfs::new();
    for name in ["a.txt", "a.js", ".txt", ".js"] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            format!("/{name}").as_bytes(),
            b"",
            &Default::default(),
        ))
        .unwrap();
    }
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // fd 10.2.0 excludes bare extension dotfiles even when hidden files are enabled.
    for (filters, expected) in [
        ("-e txt", "a.txt\n"),
        ("-e .txt", "a.txt\n"),
        ("-e ..txt", "a.txt\n"),
        ("-e ...txt", "a.txt\n"),
        ("--extension=..txt", "a.txt\n"),
        ("-e...TXT", "a.txt\n"),
        ("-e ..txt -e ...js", "a.js\na.txt\n"),
        ("-e txt -e ...txt", "a.txt\n"),
        ("-e ...missing", ""),
    ] {
        let command = format!("fd -HI --color never {filters}");
        let result = shell.exec(&command).unwrap();
        assert!(!result.used_typescript_bridge, "{command}");
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{command}");
        assert_eq!(result.stdout, expected, "{command}");
    }
}
