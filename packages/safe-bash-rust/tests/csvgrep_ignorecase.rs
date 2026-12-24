use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn csvgrep_applies_leading_python_ignorecase() {
    // The first case records csvkit 2.2.0 output; the others guard matching modes.
    for (args, input, expected) in [
        (
            "-c name -r '(?i)^a'",
            "name,n\nAlice,2\nbob,4\n",
            "name,n\nAlice,2\n",
        ),
        (
            "-c name -r '^a'",
            "name,n\nAlice,2\nalice,3\nbob,4\n",
            "name,n\nalice,3\n",
        ),
        (
            "-c name -i -r '(?i)^a'",
            "name,n\nAlice,2\nbob,4\n",
            "name,n\nbob,4\n",
        ),
        (
            "-c name -r '(?i)^[a-c]+$'",
            "name\nABC\nbac\nDog\n",
            "name\nABC\nbac\n",
        ),
        (
            "-c name -r '(?i)^alice$|^bob$'",
            "name\nALICE\nBOB\nCarol\n",
            "name\nALICE\nBOB\n",
        ),
        (
            "-c name -r '^[(][?]i[)]a$'",
            "name\n(?i)a\n(?i)A\na\n",
            "name\n(?i)a\n",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("csvgrep {args}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stderr, "", "{args}");
        assert_eq!(result.stdout, expected, "{args}");
        assert!(!result.used_typescript_bridge, "{args}");
    }
}
