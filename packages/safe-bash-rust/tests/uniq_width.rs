use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn comparison_width_is_bounded_after_character_skips() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    for (skip, width, expected) in [
        (0, usize::MAX, "xaa\nyaa\nzbb\n"),
        (1, usize::MAX - 1, "xaa\nzbb\n"),
        (1, usize::MAX, "xaa\nzbb\n"),
        (9, usize::MAX, "xaa\n"),
        (1, 0, "xaa\n"),
        (9, 0, "xaa\n"),
    ] {
        let command = format!("printf 'xaa\\nyaa\\nzbb\\n' | LC_ALL=C uniq -s {skip} -w {width}");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{command}");
        assert_eq!(result.stdout, expected, "{command}");
        assert!(!result.used_typescript_bridge);
    }
}
