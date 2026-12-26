use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn csvcut_keeps_reversed_ranges_empty() {
    // Compact csvkit 2.2.0 expectations, exercised without a reference subprocess.
    for (command, stdout) in [
        ("csvcut -c 3-1", "\n\n\n"),
        ("csvcut --zero -c 2-0", "\n\n\n"),
        ("csvcut -c 3-1,2", "name\nA\nB\n"),
        ("csvcut -C 3-1", "id,name,note\n1,A,x\n2,B,y\n"),
        ("csvcut -c 1-3 -C 2", "id,note\n1,x\n2,y\n"),
        ("csvcut -c 2-3,2", "name,note,name\nA,x,A\nB,y,B\n"),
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

#[test]
fn csvgrep_keeps_reversed_ranges_empty() {
    for (options, stdout) in [
        ("-c 2-1", "x,y\na,a\na,b\nb,a\nb,b\n"),
        ("--zero -c 1-0", "x,y\na,a\na,b\nb,a\nb,b\n"),
        ("-c 2-1 -a", "x,y\n"),
        ("-c 2-1 -i", "x,y\n"),
        ("-c 2-1 -a -i", "x,y\na,a\na,b\nb,a\nb,b\n"),
        ("-c 2-1,1", "x,y\na,a\na,b\n"),
        ("-c 1-2", "x,y\na,a\n"),
        ("-c 1-2,1", "x,y\na,a\n"),
        ("-c 1-2 -a", "x,y\na,a\na,b\nb,a\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let command = format!("csvgrep {options} -m a");
        let result = shell
            .exec_with_options(
                &command,
                ExecOptions {
                    stdin: Some("x,y\na,a\na,b\nb,a\nb,b\n".into()),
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
