use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn jq_utf8bytelength_reports_typed_errors_and_counts_unicode_bytes_without_fallback() {
    // Number and é expectations recorded with jq 1.8.2; remaining cases with jq 1.7.
    // Tests use in-memory input and never invoke a reference process.
    for (input, expected) in [
        ("1", r#""number (1) only strings have UTF-8 byte length""#),
        (
            "null",
            r#""null (null) only strings have UTF-8 byte length""#,
        ),
        (
            "true",
            r#""boolean (true) only strings have UTF-8 byte length""#,
        ),
        (
            "false",
            r#""boolean (false) only strings have UTF-8 byte length""#,
        ),
        ("[]", r#""array ([]) only strings have UTF-8 byte length""#),
        (
            "[1,2]",
            r#""array ([1,2]) only strings have UTF-8 byte length""#,
        ),
        ("{}", r#""object ({}) only strings have UTF-8 byte length""#),
        (
            r#"{"a":1}"#,
            r#""object ({\"a\":1}) only strings have UTF-8 byte length""#,
        ),
        (r#""é""#, "2"),
        (r#""""#, "0"),
        (r#""a😀""#, "5"),
        (r#""\u0000é""#, "3"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell
            .exec(&format!(
                "printf %s '{input}' | jq -c 'try utf8bytelength catch .'"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input}: {result:?}");
        assert_eq!(result.stdout, format!("{expected}\n"), "{input}");
        assert_eq!(result.stderr, "", "{input}");
        assert!(!result.used_typescript_bridge, "{input}");
    }
}
