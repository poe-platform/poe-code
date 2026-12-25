use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn bc_user_function_parameter_mismatch_recovers_at_the_next_input_line() {
    // Recorded GNU bc 1.07.1 behavior. Native runtime diagnostics retain their
    // own wording: this interpreter has no GNU bytecode addresses.
    for (program, expected) in [
        ("define f(x){return(x)}\nf(1,2);9\n4\n", "4\n"),
        ("define f(x){return(x)}\nf();9\n4\n", "4\n"),
        ("define f(){88;return(1)}\nf(2);9\n4\n", "4\n"),
        (
            "define f(x){88;return(x)}\na=7\na=f(1,2);9\na\nf(3)\n",
            "7\n88\n3\n",
        ),
        ("define f(x){88;return(x)}\na=0\nf(++a,++a);9\na\n", "2\n"),
        (
            "define f(x){88;return(x)}\ndefine g(x){return(f(1,2))}\nx=7\ng(3);9\nx\n",
            "7\n",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell
            .exec(&format!("bc <<'INPUT'\n{program}INPUT"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{program:?}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{program:?}");
        assert_eq!(
            result.stderr, "bc: Runtime error: Parameter number mismatch\n",
            "{program:?}"
        );
        assert!(!result.used_typescript_bridge, "{program:?}");
    }
}
