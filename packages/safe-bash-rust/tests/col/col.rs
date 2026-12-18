use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{Shell, ShellLimits};

#[test]
fn col_handles_overstrikes_tabs_and_reverse_feeds() {
    for (options, input, expected) in [
        ("-b", "ab\\bc\\n", "ac\n"),
        ("-bx", "ab\\bc\\tZ\\n", "ac      Z\n"),
        ("", "ab\\bc\\n", "ab\u{8}c\n"),
        ("-b", "abc\\rX\\n", "Xbc\n"),
        ("-b", "a\\nb\\vc\\n", "ac\nb\n"),
        ("-bx", "a\\nb\\0337c\\n", "ac\nb\n"),
        ("-bx", "a\\0337b\\n", ""),
        ("-b", "        x   \\n", "\tx\n"),
        ("-b", "plain", "plain\n"),
        ("-b", "\\n\\n", "\n\n"),
        ("-b", "", ""),
        ("-b", "aé\\bZ\\n", "aZ\n"),
        ("-bx", "界\\tZ\\n", "界      Z\n"),
        ("--no-backspaces --spaces", "a\\ta\\bX\\n", "a       X\n"),
        ("-h -h", "a\\tZ\\n", "a\tZ\n"),
        ("-x -x", "a\\tZ\\n", "a       Z\n"),
        ("-p", "a\\001b\\n", "a\u{1}b\n"),
        ("", "a\\001b\\n", "ab\n"),
        ("", "a\\000b\\n", "ab\n"),
        ("-p", "a\\000b\\n", "a\0b\n"),
        ("-bx", "a\\0339b\\n", "a\n b\n"),
        ("-bx", "a\\0338b\\n", "ab\n"),
        ("-bx", "a\\0339b\\0339c\\n", "a\n bc\n"),
        ("-bx", "a\\0338b\\0338c\\n", ""),
        ("-bx", "a\\0339b\\0338c\\n", "a c\n b\n"),
        ("-bx", "\\0338\\na", "\na\n"),
        ("-bx", "\\0338\\0338\\0338a", "a\n"),
        ("-bx", "a\\0339b", "a\n b\n"),
        ("-bx", "\\0339\\0339\\0339", "\n\n"),
        ("-bx", "\\0338\\0338\\0338", ""),
        ("-bfx", "\\0338\\0338\\0338", ""),
        ("-bfx", "a\\0339b\\n", "a\u{1b}9\r b\n\u{1b}9"),
        ("-bfx", "a\\0339b", "a\u{1b}9\r b\u{1b}9\r"),
        ("-bfx", "a\\0338b\\n", " b\u{1b}9\ra\n"),
        ("-bfx", "a\\0339b\\0339c\\n", "a\u{1b}9\r b\u{1b}9\r  c\n"),
        ("-bfx", "a\\0339b\\0338c\\n", "a c\u{1b}9\r b\u{1b}9\r"),
        ("-bfx", "a\\n\\n\\0338b", "a\n\u{1b}9b\u{1b}9\r"),
        ("-bfx", "\\0339a", "\u{1b}9\ra\u{1b}9\r"),
        ("-bfx", "\\0338\\0338\\0338a", "a\n"),
        ("-bfx", "a\\0339\\n", "a\n\n"),
        ("-bfx", "", ""),
        ("--fine --spaces", "a\\0339b\\n", "a\u{1b}9\r b\n\u{1b}9"),
        ("--fi -x", "a\\0339b\\n", "a\u{1b}9\r b\n\u{1b}9"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("printf '{input}' | col {options}"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options} {input}: {result:?}");
        assert_eq!(result.stdout, expected, "{options} {input}");
        assert_eq!(result.stderr, "");
    }
}

#[test]
fn col_is_discoverable_and_validates_arguments_and_utf8() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("command -v col").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(result.stdout.contains("col"));
    for option in [
        "--help",
        "-H",
        "--version",
        "-V",
        "--help file",
        "--he",
        "--ver",
    ] {
        let result = shell.exec(&format!("col {option}")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(result.stdout.contains("col"));
    }
    let result = shell.exec("printf 'a\\tb\\n' | col --sp").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "a       b\n");
    for args in ["--bad", "file", "--spaces=yes", "-- file", "-"] {
        let result = shell.exec(&format!("col {args}")).unwrap();
        assert_eq!(result.exit_code, 1, "{args}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.starts_with("col:"));
    }
    let result = shell.exec("printf '\\377' | col").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(result.stdout, "");
    assert!(result.stderr.contains("UTF-8"));
}

#[test]
fn col_reads_redirects_and_enforces_input_and_output_limits() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/data",
        b"a\tb\n",
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("col -x < /data").unwrap();
    assert_eq!(result.stdout, "a       b\n");
    shell.set_limits(ShellLimits {
        max_input_bytes: 2,
        ..Default::default()
    });
    let result = shell.exec("col < /data").unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "");
    assert!(result.stderr.contains("file too large"));
    shell.set_limits(ShellLimits {
        max_output_bytes: 2,
        ..Default::default()
    });
    assert!(
        shell
            .exec("col -x < /data")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
}

#[test]
fn col_preserves_utf8_and_cursor_state_at_read_boundaries() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let input = format!("{}é\u{8}Z\tX\n", " ".repeat(65535));
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/data",
        input.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("col -bx < /data").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, format!("{}Z        X\n", " ".repeat(65535)));
    let input = format!("a{}\u{1b}9b\u{1b}8c\n", "\r".repeat(65534));
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/data",
        input.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("col -bx < /data").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "ac\nb\n");
    let result = shell.exec("col -bfx < /data").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "ac\u{1b}9\rb\u{1b}9\r");
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/data",
        &[0xc3],
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("col < /data").unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(result.stderr.contains("UTF-8"));
}
