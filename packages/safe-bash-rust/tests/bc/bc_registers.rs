use safe_bash_rust::Shell;

#[test]
fn bc_reads_current_register_values() {
    // Reported GNU bc outputs and register expressions, using the in-memory shell.
    for (program, expected) in [
        ("ibase=16;ibase;obase=12;obase", "16\n 01 00\n"),
        ("scale=12;scale;scale+=2;scale", "12\n14\n"),
        ("ibase;obase;scale", "10\n10\n0\n"),
        (
            "scale=3;x=scale;scale=scale+2;x;scale;scale(1.25)",
            "3\n5\n2\n",
        ),
        ("ibase=2;ibase+ibase;(ibase)", "4\n2\n"),
        ("obase=16;obase+1;(obase)", "11\n10\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("printf %s '{program}\n' | bc"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{program}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{program}");
        assert_eq!(result.stdout, expected, "{program}");
    }
}
