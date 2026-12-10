use safe_bash_rust::Shell;

#[test]
fn ncal_defaults_to_sunday_and_honors_explicit_week_starts() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (flags, first, last) in [
        ("", "Su     4 11 18 25", "Sa  3 10 17 24 31"),
        ("-s", "Su     4 11 18 25", "Sa  3 10 17 24 31"),
        ("-M", "Mo     5 12 19 26", "Su  4 11 18 25"),
        ("-N", "Mo     5 12 19 26", "Su  4 11 18 25"),
    ] {
        let result = shell.exec(&format!("ncal {flags} 1 2032")).unwrap();
        assert_eq!(result.exit_code, 0, "{flags}: {result:?}");
        assert_eq!(result.stderr, "");
        let lines: Vec<_> = result.stdout.lines().collect();
        assert_eq!(lines[1].trim_end(), first, "{flags}");
        assert_eq!(lines[7].trim_end(), last, "{flags}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn ncal_aligns_headers_and_adjacent_months_without_repeated_weekday_columns() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (args, header, row_width) in [
        ("3 2032", "    March 2032        ", 20),
        (
            "-3 1 2032",
            "    December 2031     January 2032      February 2032     ",
            56,
        ),
        (
            "-j -w -A1 12 2031",
            "    December 2031           January 2032            ",
            50,
        ),
    ] {
        let result = shell.exec(&format!("ncal {args}")).unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stderr, "");
        let lines: Vec<_> = result.stdout.lines().collect();
        assert_eq!(lines[0], header, "{args}");
        for line in &lines[1..] {
            assert_eq!(line.len(), row_width, "{args}: {line:?}");
        }
        assert!(!result.used_typescript_bridge);
    }
    let year = shell.exec("ncal 2032").unwrap();
    assert_eq!(year.exit_code, 0, "{year:?}");
    assert_eq!(
        year.stdout.lines().next(),
        Some("                                  2032")
    );
}
