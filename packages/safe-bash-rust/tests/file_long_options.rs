use safe_bash_rust::Shell;

#[test]
fn file_accepts_unique_long_option_prefixes() {
    // Recorded file/libmagic 5.45 outputs; no native executable is needed.
    for (args, expected) in [
        ("--mime-t a", "a: text/plain\n"),
        ("--mime-enc a", "a: us-ascii\n"),
        ("--brie a", "ASCII text\n"),
        ("--mime a", "a: text/plain; charset=us-ascii\n"),
        ("'--sep==>' a", "a=> ASCII text\n"),
        ("--sep '=>' a", "a=> ASCII text\n"),
        ("--files-f names", "a: ASCII text\n"),
        ("-- --brie", "--brie: ASCII text\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("printf 'hello\\n' >a; printf 'hello\\n' >./--brie; printf 'a\\n' >names; file {args}"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stderr, "", "{args}");
        assert_eq!(result.stdout, expected, "{args}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn file_rejects_ambiguous_unknown_and_unsupported_long_options() {
    for option in [
        "--mi",
        "--mime-",
        "--no",
        "--p",
        "--pr",
        "--d",
        "--e",
        "--ex",
        "--unknown",
        "--uncomp",
        "--magic-f",
        "--mime-t=yes",
        "--sep",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let operand = if option == "--sep" { "" } else { " -" };
        let result = shell
            .exec(&format!("printf 'hello\\n' | file {option}{operand}"))
            .unwrap();
        assert_eq!(result.exit_code, 2, "{option}: {result:?}");
        assert_eq!(result.stdout, "", "{option}");
        assert!(!result.stderr.is_empty(), "{option}");
        assert!(!result.used_typescript_bridge);
    }
}
