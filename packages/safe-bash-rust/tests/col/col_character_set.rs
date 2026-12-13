use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn col_preserves_character_sets_through_overstrikes_and_line_sorting() {
    for (input, expected) in [
        ("a\u{e}b\u{f}c\n", "a\u{e}b\u{f}c\n"),
        ("\u{e}a\n", "\u{e}a\u{f}\n"),
        ("a\u{e}\u{f}b\n", "ab\n"),
        ("a\u{e}b\u{f}\u{8}c\n", "ac\n"),
        ("a\nb\u{e}c\u{f}\u{b}d\n", "a d\nb\u{e}c\u{f}\n"),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input",
            input.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("col -bx < /input").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}
