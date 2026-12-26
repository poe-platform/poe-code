use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn csvcut_selects_empty_header_names_in_order_with_duplicates() {
    // The first case is recorded from csvkit 2.2.0 / agate 1.14.2.
    for (command, expected) in [
        ("csvcut -c ,1", ",\nx,x\n"),
        ("csvcut -c b,,1", "b,,\ny,x,x\n"),
        ("csvcut -c 1,", ",\nx,x\n"),
        ("csvcut --zero -c ,0", ",\nx,x\n"),
        ("csvcut -C ''", "b\ny\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                command,
                ExecOptions {
                    stdin: Some(",b\nx,y\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, expected, "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge);
    }
}
