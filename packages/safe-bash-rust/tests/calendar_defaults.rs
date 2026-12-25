use safe_bash_rust::Shell;

#[test]
fn ncal_julian_calendar_places_february_1900_on_the_correct_weekdays() {
    let (mut shell, _) = Shell::with_memory_fs();
    // Recorded BSD ncal 12.1.8 output, including its trailing spaces.
    let expected = concat!(
        "    February 1900     \n",
        "Su     6 13 20 27   \n",
        "Mo     7 14 21 28   \n",
        "Tu  1  8 15 22 29   \n",
        "We  2  9 16 23      \n",
        "Th  3 10 17 24      \n",
        "Fr  4 11 18 25      \n",
        "Sa  5 12 19 26      \n",
    );
    for args in ["-J 2 1900", "-hJ 2 1900", "-J 29 2 1900"] {
        let result = shell.exec(&format!("ncal {args}")).unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, expected, "{args}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn default_calendars_keep_gregorian_february_1900_and_distinct_layouts() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (command, expected) in [
        (
            "ncal",
            concat!(
                "    February 1900     \n",
                "Su     4 11 18 25   \n",
                "Mo     5 12 19 26   \n",
                "Tu     6 13 20 27   \n",
                "We     7 14 21 28   \n",
                "Th  1  8 15 22      \n",
                "Fr  2  9 16 23      \n",
                "Sa  3 10 17 24      \n",
            ),
        ),
        (
            "cal",
            concat!(
                "   February 1900      \n",
                "Su Mo Tu We Th Fr Sa  \n",
                "             1  2  3  \n",
                " 4  5  6  7  8  9 10  \n",
                "11 12 13 14 15 16 17  \n",
                "18 19 20 21 22 23 24  \n",
                "25 26 27 28           \n",
                "                      \n",
            ),
        ),
    ] {
        let result = shell.exec(&format!("{command} 2 1900")).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, expected, "{command}");
        assert!(!result.used_typescript_bridge);
        let invalid = shell.exec(&format!("{command} 29 2 1900")).unwrap();
        assert_eq!(invalid.exit_code, 1);
        assert_eq!(invalid.stdout, "");
    }
}

#[test]
fn julian_calendar_applies_to_horizontal_layout_and_day_of_year_numbering() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (script, row) in [
        ("ncal -J -b 2 1900", "27 28 29"),
        ("ncal -Jj 2 1900", "Tu  32  39  46  53  60"),
        ("ncal -J -M 2 1900", "Tu  1  8 15 22 29"),
        ("ncal -J 3 9 1752", "Th  3 10 17 24"),
        ("ncal -Jj 9 1752", "Th 247 254 261 268"),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.exit_code, 0, "{script}: {result:?}");
        assert_eq!(result.stderr, "");
        assert!(
            result.stdout.lines().any(|line| line.trim_end() == row),
            "{script}: {}",
            result.stdout
        );
        assert!(!result.used_typescript_bridge);
    }
    let reform = shell.exec("ncal 9 1752").unwrap();
    assert_eq!(reform.exit_code, 0);
    assert!(
        reform
            .stdout
            .lines()
            .any(|line| line.trim_end() == "Th 14 21 28")
    );
    assert_eq!(shell.exec("ncal 3 9 1752").unwrap().exit_code, 1);
}

#[test]
fn ncal_defaults_to_sunday_and_honors_explicit_week_starts() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (flags, first, last) in [
        ("", "Su     4 11 18 25", "Sa  3 10 17 24 31"),
        ("-S", "Su     4 11 18 25", "Sa  3 10 17 24 31"),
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
