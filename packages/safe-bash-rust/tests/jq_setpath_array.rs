use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn setpath_array_component_preserves_update_error_without_bridge() {
    // Recorded jq 1.8.2 expectations; no reference process runs in tests.
    for (filter, expected) in [
        (
            r#"try ["OK", setpath([[1]]; 1)] catch ["KO", .]"#,
            "[\"KO\",\"Cannot update field at array index of array\"]\n",
        ),
        (
            r#"try ["OK", setpath([1]; 1)] catch ["KO", .]"#,
            "[\"OK\",[null,1]]\n",
        ),
        (
            r#"try ["OK", getpath([[1]])] catch ["KO", .]"#,
            "[\"KO\",\"Cannot index array with array\"]\n",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell
            .exec(&format!("printf '[]' | jq -c '{filter}'"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {result:?}");
        assert_eq!(result.stdout, expected, "{filter}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}
