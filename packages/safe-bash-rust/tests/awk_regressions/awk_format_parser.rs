use safe_bash_rust::{Shell, ShellLimits};

#[test]
fn positional_printf_uses_value_width_and_precision_arguments() {
    // Compact GNU Awk 5.2.1 reference results; no reference process runs here.
    for (program, expected) in [
        (r#"BEGIN{printf "%2$s:%1$s","one","two"}"#, "two:one"),
        (r#"BEGIN{printf "%2$s|%1$d|%3$*1$.*4$f\n",5,"x",1.25,2}"#, "x|5| 1.25\n"),
        (r#"BEGIN{print sprintf("%2$s:%1$s:%2$s", "one", "two")}"#, "two:one:two\n"),
        (r#"BEGIN{printf "%%:%3$*1$.*2$f:",-6,2,1.25}"#, "%:1.25  :"),
        (r#"BEGIN{printf "%2$.*1$s|%2$.*1$f",-1,1.25}"#, "1.25|1.250000"),
        (r#"BEGIN{printf "%%:%*.*f:%s",6,2,1.25,"end"}"#, "%:  1.25:end"),
        (r#"BEGIN{printf "%*2$s", "x",3}"#, "  x"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("awk '{program}'")).unwrap();
        assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (0, expected, ""), "{program}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn positional_printf_checks_arguments_and_amounts() {
    for (format, values, error) in [
        ("%2$s", "1", "not enough arguments for format"),
        ("%1$*2$s", "1", "not enough arguments for format"),
        ("%1$.*2$f", "1", "not enough arguments for format"),
        ("%4294967297$s", "1", "not enough arguments for format"),
        ("%0$s", "1", "unsupported format"),
        ("%1$*0$s", "1", "unsupported format"),
        ("%2$s %s", "1,2", "must use positional arguments on all formats or none"),
        ("%s %2$s", "1,2", "must use positional arguments on all formats or none"),
        ("%2$*s", "1,2", "must use positional arguments on all formats or none"),
        ("%2$.*f", "1,2", "must use positional arguments on all formats or none"),
        ("%1$*2$d", "1,strtonum(\"-inf\")", "excessive format width or precision"),
        ("%1$.*2$f", "1,9007199254740992", "excessive format width or precision"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("awk 'BEGIN{{printf \"{format}\",{values}}}'")).unwrap();
        assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (2, "", format!("awk: {error}\n").as_str()), "{format}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn positional_printf_preserves_output_limits() {
    for limit in [6, 7] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(ShellLimits { max_output_bytes: limit, ..Default::default() });
        let result = shell.exec(r#"awk 'BEGIN{printf "%2$s:%1$s","one","two"}'"#);
        if limit == 7 {
            let result = result.unwrap();
            assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (0, "two:one", ""));
            assert!(!result.used_typescript_bridge);
        } else {
            assert!(result.unwrap_err().contains("maxOutputBytes"));
        }
    }
}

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
