use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

// Recorded jq 1.8.2 results; no reference executable is needed by the tests.
#[test]
fn explicit_paths_check_length_before_traversing_null() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    for operation in ["getpath", "delpaths"] {
        for (length, expected) in [
            (10000, "null\n"),
            (10001, "\"Path too deep\"\n"),
            (10002, "\"Path too deep\"\n"),
        ] {
            let path = format!("[range({length}) | 0]");
            let argument = if operation == "delpaths" {
                format!("[{path}]")
            } else {
                path
            };
            let filter = format!("try {operation}({argument}) catch .");
            let result = shell
                .exec_with_options(&format!("jq -nc '{filter}'"), ExecOptions::default())
                .unwrap();
            assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
            assert_eq!(result.stdout, expected, "{filter}");
            assert_eq!(result.stderr, "", "{filter}");
            assert!(!result.used_typescript_bridge);
        }
    }
}
