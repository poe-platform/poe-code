use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn caught_arithmetic_values_match_jq_1_8_2_without_fallback() {
    // Recorded jq 1.8.2 values, including jq.test:2001 and jq.test:2014.
    for (filter, expected) in [
        (
            r#""very-long-long-long-long-string" | try (.-.) catch ."#,
            r#""string (\"very-long-long-long-long...\") and string (\"very-long-long-long-long...\") cannot be subtracted""#,
        ),
        (
            r#"123456789012345678901234567890 | try (. + "x") catch ."#,
            r#""number (12345678901234567890123456...) and string (\"x\") cannot be added""#,
        ),
        (
            r#""short" | try (.-.) catch ."#,
            r#""string (\"short\") and string (\"short\") cannot be subtracted""#,
        ),
        ("7 | try (.-.) catch .", "0"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell.exec(&format!("jq -nc '{filter}'")).unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {result:?}");
        assert_eq!(result.stdout, format!("{expected}\n"), "{filter}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}
