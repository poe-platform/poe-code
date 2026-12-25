use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn flatten_preserves_caught_negative_depth_error_without_fallback() {
    // Recorded jq 1.8.2 caught error and valid-depth controls.
    for (filter, expected) in [
        (
            "try flatten(-1) catch .",
            "\"flatten depth must not be negative\"\n",
        ),
        ("flatten(0)", "[0,[1],[[2]],[[[3]]]]\n"),
        ("flatten(1)", "[0,1,[2],[[3]]]\n"),
        ("flatten", "[0,1,2,3]\n"),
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
                &format!("printf %s '[0, [1], [[2]], [[[3]]]]' | jq -c '{filter}'"),
                ExecOptions::default(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{filter}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}
