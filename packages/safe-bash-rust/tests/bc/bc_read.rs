use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn bc_read_consumes_stdin_from_file_programs() {
    // Recorded GNU bc outputs, also retained by the TypeScript command tests.
    for (program, input, expected) in [
        ("x=read();y=read();x+y\n", "12\n7\n", "19\n"),
        ("a=read();b=read();a*b\n", "6\n7\n2+2\n", "42\n4\n"),
        ("read();read();halt\n", "  -1.25 +.5\n", "-1.25\n.5\n"),
        (
            "ibase=16;read();ibase=2;read();halt\n",
            "FF\n10.1\n",
            "255\n2.5\n",
        ),
        ("ibase=36;read();halt\n", "ZZ\n", "1295\n"),
        (
            "define f(){ibase=2;return read();}\nf();halt\n",
            "10\n",
            "2\n",
        ),
        ("s=0;for(i=0;i<3;i++)s+=read();s;halt\n", "1 2 3\n", "6\n"),
        ("read();read();halt\n", "1\\\n2\n3\n", "12\n3\n"),
        ("read();halt\n", "7", "7\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!(
                "printf %s '{program}' >a; printf %s '{input}' | bc a"
            ))
            .unwrap();
        assert_eq!(result.stdout, expected, "{program}");
        assert_eq!(result.stderr, "", "{program}");
        assert_eq!(result.exit_code, 0, "{program}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn bc_read_shares_stdin_across_files_and_preserves_remaining_programs() {
    let (mut shell, _) = Shell::with_memory_fs();
    for args in ["a b", "a b -"] {
        let result = shell.exec(&format!(
            "printf 'x=read()\\n' >a; printf 'x+read()\\n' >b; printf '12\\n7\\nx+1\\n' | bc {args}"
        )).unwrap();
        assert_eq!(result.stdout, "19\n13\n", "{args}");
        assert_eq!(result.stderr, "", "{args}");
        assert_eq!(result.exit_code, 0, "{args}");
    }
}

#[test]
fn bc_read_reports_invalid_input_and_resumes_the_next_program_line() {
    for (input, error) in [("", "reached end of input"), ("?\n", "expected a number")] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "printf 'read();99\\n2+2\\n' >a; printf %s '{input}' | bc a"
            ))
            .unwrap();
        assert_eq!(result.stdout, "4\n");
        assert_eq!(result.stderr, format!("bc: read() {error}\n"));
        assert_eq!(result.exit_code, 0);
    }
}
