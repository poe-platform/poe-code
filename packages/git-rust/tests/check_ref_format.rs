use git_rust::{MemoryFs, execute_git_cli};

#[test]
fn check_ref_format_uses_git_byte_rules_for_controls() {
    let fs = MemoryFs::new();
    // Recorded Git 2.56.1 results; Unicode C1 characters contain no forbidden bytes.
    for (name, exit_code) in [
        ("refs/a\u{80}b", 0),
        ("refs/a\u{85}b", 0),
        ("refs/a\u{9f}b", 0),
        ("refs/a\u{200b}b", 0),
        ("refs/a\u{01}b", 1),
        ("refs/a\u{1f}b", 1),
        ("refs/a\u{7f}b", 1),
    ] {
        let result = execute_git_cli(&fs, "/repo", &["check-ref-format", name]);
        assert_eq!(result.exit_code, exit_code, "{name:?}");
        assert_eq!(result.stdout, "", "{name:?}");
        assert_eq!(result.stderr, "", "{name:?}");
    }
}

#[test]
fn unicode_refs_keep_component_and_onelevel_rules() {
    let fs = MemoryFs::new();
    for name in [
        "a\u{85}b",
        "refs/.a\u{85}b",
        "refs/a\u{85}b.lock",
        "refs/a\u{85}b.lock/main",
        "refs/a\u{85}b.",
        "refs/a\u{85}..b",
        "refs/a\u{85}@{b",
        "refs/a\u{85}//b",
        "/refs/a\u{85}b",
        "refs/a\u{85}b/",
    ] {
        let result = execute_git_cli(&fs, "/repo", &["check-ref-format", name]);
        assert_eq!(result.exit_code, 1, "{name:?}");
    }
    for option in ["--allow-onelevel", "--branch"] {
        let result = execute_git_cli(&fs, "/repo", &["check-ref-format", option, "a\u{85}b"]);
        assert_eq!(result.exit_code, 0, "{option}");
        assert_eq!(result.stderr, "", "{option}");
    }
}
