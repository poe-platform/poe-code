use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn bc_runtime_errors_skip_the_input_unit_and_resume_at_the_next_line() {
    // Recorded GNU bc 1.07.1 behavior: arithmetic errors diagnose, discard
    // the remaining input unit, and continue with status 0. Keep the native
    // diagnostic wording; this interpreter does not use GNU bytecode addresses.
    for (input, expected, diagnostics) in [
        ("1/0;99\n4\n", "4\n", vec!["Divide by zero"]),
        (
            "sqrt(-4);99\n4\n",
            "4\n",
            vec!["Square root of a negative number"],
        ),
        ("7;1/0;99\nlast\n", "7\n7\n", vec!["Divide by zero"]),
        ("a=7;a=1/0;99\na\n", "7\n", vec!["Divide by zero"]),
        ("a=7;a/=0;99\na\n", "7\n", vec!["Divide by zero"]),
        ("1/0;99", "", vec!["Divide by zero"]),
        (
            "1/0;99\nsqrt(-4);88\n4\n",
            "4\n",
            vec!["Divide by zero", "Square root of a negative number"],
        ),
        ("{7;\n1/0;\n99;}\n4\n", "7\n4\n", vec!["Divide by zero"]),
        (
            "define f(){auto a;a=9;return(1/0);}\na=7;f();99\na\n",
            "7\n",
            vec!["Divide by zero"],
        ),
        ("1/0;\\\n99\n4\n", "4\n", vec!["Divide by zero"]),
        ("1/0;99\nhalt\n4\n", "", vec!["Divide by zero"]),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell
            .exec(&format!("bc <<'INPUT'\n{input}\nINPUT"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input:?}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{input:?}");
        assert_eq!(
            result.stderr.lines().count(),
            diagnostics.len(),
            "{input:?}"
        );
        for (line, diagnostic) in result.stderr.lines().zip(diagnostics) {
            assert!(line.ends_with(diagnostic), "{input:?}: {line}");
        }
        assert!(!result.used_typescript_bridge, "{input:?}");
    }
}
