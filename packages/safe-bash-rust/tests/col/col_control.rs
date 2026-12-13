use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
#[test]
fn col_accepts_native_escape_control_line_motions() {
    for (flags, input, expected) in [
        ("-bx", "a\nb\x1b\x07c\n", "ac\nb\n"),
        ("-bfx", "a\x1b\x08b\n", " b\x1b9\ra\n"),
        ("-bfx", "a\x1b\tb\n", "a\x1b9\r b\n\x1b9"),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input",
            input.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec(&format!("col {flags} < /input")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}
