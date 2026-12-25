use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn nan_array_assignment_matches_jq_without_the_typescript_bridge() {
    // Recorded with jq 1.8.2; no reference process runs in tests.
    for (filter, expected) in [
        (
            "try ([range(3)] | .[nan] = 9) catch .",
            "\"Cannot set array element at NaN index\"\n",
        ),
        (
            "try ([range(3)] | .[nan] |= 9) catch .",
            "\"Cannot set array element at NaN index\"\n",
        ),
        (
            "try ([range(3)] | setpath([nan]; 9)) catch .",
            "\"Cannot set array element at NaN index\"\n",
        ),
        (
            "try (null | .[nan] = 9) catch .",
            "\"Cannot set array element at NaN index\"\n",
        ),
        (
            "try ({a: [0,1,2]} | .a[nan] = 9) catch .",
            "\"Cannot set array element at NaN index\"\n",
        ),
        ("[range(3)] | .[1] = 9", "[0,9,2]\n"),
        ("[range(3)] | .[-1] = 9", "[0,1,9]\n"),
        ("[range(3)] | .[nan]", "null\n"),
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
        assert_eq!(result.stdout, expected, "{filter}");
        assert_eq!(result.stderr, "", "{filter}");
        assert!(!result.used_typescript_bridge, "{filter}");
    }
}
