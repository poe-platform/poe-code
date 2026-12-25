use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn string_slice_update_matches_jq_without_fallback() {
    // Recorded jq 1.8.2 caught value from jq.test:2479, with an array-write control.
    for (filter, expected) in [
        (
            r#"try ("foobar" | .[1.5:3.5] = "xyz") catch ."#,
            "\"Cannot update string slices\"\n",
        ),
        ("[0,1,2,3,4] | .[1.5:3.5] = [9]", "[0,9,4]\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("jq -c '{filter}'"),
                ExecOptions {
                    stdin: Some("null".into()),
                    ..ExecOptions::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{filter}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}
