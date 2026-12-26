use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn nonnegative_counts_saturate_without_accepting_invalid_syntax() {
    let cases: Vec<(String, String, String, i32)> =
        serde_json::from_str(include_str!("fixtures/uniq-counts.json")).unwrap();
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    for locale in ["C", "C.UTF-8"] {
        for (args, stdout, stderr, exit_code) in &cases {
            let command = format!("LC_ALL={locale} uniq {args}");
            let result = shell
                .exec_with_options(
                    &command,
                    ExecOptions {
                        stdin: Some("A x\nB x\nC y\n".into()),
                        ..ExecOptions::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, *exit_code, "{command}: {}", result.stderr);
            assert_eq!(&result.stdout, stdout, "{command}");
            assert_eq!(&result.stderr, stderr, "{command}");
            assert!(!result.used_typescript_bridge);
        }
    }
}
