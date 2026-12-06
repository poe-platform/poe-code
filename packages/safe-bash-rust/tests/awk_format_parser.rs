use safe_bash_rust::Shell;

#[test]
fn numeric_format_parser_checks_arguments_and_amounts() {
    for (program, status, stdout, stderr) in [
        ("BEGIN{printf \"%ld:%hd:%Lf\",123,456,1.5}", 0, "123:456:1.500000", ""),
        ("BEGIN{print \"before\";printf \"%d %d\",1}", 2, "before\n", "awk: not enough arguments for format\n"),
        ("BEGIN{printf \"%*d\",1}", 2, "", "awk: not enough arguments for format\n"),
        ("BEGIN{printf \"%*d\",strtonum(\"-inf\"),1}", 2, "", "awk: excessive format width or precision\n"),
        ("BEGIN{printf \"%999999999999999999999999d\",1}", 2, "", "awk: excessive format width or precision\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("awk '{program}'")).unwrap();
        assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (status, stdout, stderr), "{program}");
        assert!(!result.used_typescript_bridge);
    }
}
