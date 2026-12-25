use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn bc_rejects_adjacent_expressions_and_resumes_on_the_next_line() {
    // GNU bc 1.07.1: `1 2\n3\n` prints only `3\n`, reports a syntax
    // error, and exits successfully. Reference binaries are not needed here.
    for input in [
        "1 2\n3\n",
        "1\t2\n3\n",
        "1 /* gap */ 2\n3\n",
        "a b\n3\n",
        "1 + (2 3)\n3\n",
        "a=7\na=1 2\na-4\n",
        "7\n1 2\nlast\n",
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell.exec(&format!("bc <<'INPUT'\n{input}INPUT")).unwrap();
        assert_eq!(result.exit_code, 0, "{input:?}: {}", result.stderr);
        let expected = if input.starts_with("7\n") {
            "7\n7\n"
        } else {
            "3\n"
        };
        assert_eq!(result.stdout, expected, "{input:?}");
        assert_eq!(result.stderr, "bc: syntax error\n", "{input:?}");
        assert!(!result.used_typescript_bridge, "{input:?}");
    }
}

#[test]
fn bc_keeps_separated_expressions_and_uninitialized_variables() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    let result = shell
        .exec(
            "bc <<'INPUT'\n1; 2\n3\nunset_variable1\n1 + 2\n1.2 + .3\n0 && (x=1); x; 1 && 2\nINPUT",
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "1\n2\n3\n0\n3\n1.5\n0\n0\n1\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}
