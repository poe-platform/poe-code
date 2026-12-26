use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn csvcut_defaults_an_omitted_range_start_to_literal_one() {
    // csvkit 2.2.0 uses literal 1 before applying the column offset.
    for (command, stdout) in [
        ("csvcut --zero -c :1", "name\nA\nB\n"),
        ("csvcut --zero -c :2", "name,note\nA,x\nB,y\n"),
        ("csvcut --zero -C :1", "id,note\n1,x\n2,y\n"),
        ("csvcut -c :1", "id\n1\n2\n"),
        ("csvcut --zero -c 0", "id\n1\n2\n"),
        ("csvcut --zero -c 0:2", "id,name,note\n1,A,x\n2,B,y\n"),
        ("csvcut --zero -c 1-2", "name,note\nA,x\nB,y\n"),
        ("csvcut -c 1:2", "id,name\n1,A\n2,B\n"),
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
                    stdin: Some("id,name,note\n1,A,x\n2,B,y\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, stdout, "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge);
    }
}
