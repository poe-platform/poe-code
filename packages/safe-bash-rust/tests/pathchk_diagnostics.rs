use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn portable_character_diagnostics_escape_controls_and_quote_the_filename() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    // Recorded GNU coreutils diagnostics in the C locale, including BEL.
    for (character, escaped, filename) in [
        ('\u{7}', r"\a", r"'x'$'\a''y'"),
        ('\u{8}', r"\b", r"'x'$'\b''y'"),
        ('\t', r"\t", r"'x'$'\t''y'"),
        ('\n', r"\n", r"'x'$'\n''y'"),
        ('\u{b}', r"\v", r"'x'$'\v''y'"),
        ('\u{c}', r"\f", r"'x'$'\f''y'"),
        ('\r', r"\r", r"'x'$'\r''y'"),
        ('\u{1b}', r"\033", r"'x'$'\033''y'"),
        ('\u{1}', r"\001", r"'x'$'\001''y'"),
        ('\'', r"\'", "\"x'y\""),
        ('\\', r"\\", r"'x\y'"),
        ('"', "\"", "'x\"y'"),
    ] {
        shell.set_env("NAME", &format!("x{character}y"));
        let result = shell.exec("pathchk -p -- \"$NAME\"").unwrap();
        assert_eq!(result.exit_code, 1);
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            format!("pathchk: non-portable character '{escaped}' in file name {filename}\n"),
            "{character:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
