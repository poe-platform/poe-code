use safe_bash_rust::Shell;

#[test]
fn stdbuf_usage_errors_include_help_hint() {
    // Recorded GNU coreutils 9.7 diagnostics, with argv[0] normalized to stdbuf.
    for (args, diagnostic) in [
        ("", "missing operand"),
        ("-o0", "missing operand"),
        ("--", "missing operand"),
        ("printf child", "you must specify a buffering mode option"),
        ("--output", "option '--output' requires an argument"),
        ("-x0 printf child", "invalid option -- 'x'"),
        ("--unknown printf child", "unrecognized option '--unknown'"),
        ("--=yes printf child", "unrecognized option '--=yes'"),
        ("-=yes printf child", "invalid option -- '='"),
        ("-iL printf child", "line buffering stdin is meaningless"),
        (
            "'--input= Lx' printf child",
            "line buffering stdin is meaningless",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("stdbuf {args}")).unwrap();
        assert_eq!(result.exit_code, 125, "{args}: {result:?}");
        assert_eq!(result.stdout, "", "{args}");
        assert_eq!(
            result.stderr,
            format!("stdbuf: {diagnostic}\nTry 'stdbuf --help' for more information.\n"),
            "{args}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn stdbuf_missing_short_argument_includes_help_hint() {
    // This first-line diagnostic differs from GNU; check only the recorded trailer.
    for args in ["-o"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("stdbuf {args}")).unwrap();
        assert_eq!(result.exit_code, 125, "{args}: {result:?}");
        assert_eq!(result.stdout, "", "{args}");
        assert_eq!(
            result.stderr.split_once('\n').map(|(_, trailer)| trailer),
            Some("Try 'stdbuf --help' for more information.\n"),
            "{args}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn stdbuf_invalid_modes_omit_help_hint() {
    for mode in ["BAD", "", "-1", "1.5K", "18446744073709551616", "16E"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("stdbuf --output='{mode}' printf child"))
            .unwrap();
        assert_eq!(result.exit_code, 125, "{mode}: {result:?}");
        assert_eq!(result.stdout, "", "{mode}");
        assert_eq!(result.stderr, format!("stdbuf: invalid mode '{mode}'\n"));
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn stdbuf_forwards_streams_arguments_and_status() {
    for (script, stdout, stderr, status) in [
        ("printf 'a\\n' | stdbuf -oL cat", "a\n", "", 0),
        (
            "stdbuf --output=L --error 0 --input=4KiB printf '%s\\n' 'a; echo injected' --help",
            "a; echo injected\n--help\n",
            "",
            0,
        ),
        (
            "stdbuf -o0 sh -c 'printf error >&2; exit 7'",
            "",
            "error",
            7,
        ),
        ("stdbuf -o 1M -- false", "", "", 1),
        ("stdbuf -o0 stdbuf -oL echo nested", "nested\n", "", 0),
        (
            "stdbuf -o0 sh -c 'printf x; printf y >&2; printf z' 2>&1",
            "xyz",
            "",
            0,
        ),
        ("printf abc | { stdbuf -o0 head -c1; cat; }", "abc", "", 0),
        (
            "echo() { printf hidden; }; stdbuf -o0 echo expected; echo",
            "expected\nhidden",
            "",
            0,
        ),
        (
            "f() { printf inherited; }; export -f f; stdbuf -o0 sh -c f",
            "inherited",
            "",
            0,
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(script).unwrap();
        assert_eq!(
            (
                result.stdout.as_str(),
                result.stderr.as_str(),
                result.exit_code
            ),
            (stdout, stderr, status),
            "{script}"
        );
    }
}

#[test]
fn stdbuf_validates_modes_before_running_commands() {
    for options in [
        "",
        "-iL",
        "-oBAD",
        "--output=",
        "-o-1",
        "-o1.5K",
        "-o1B",
        "-o18446744073709551616",
        "-o16E",
        "-o18446744073709551615Q",
        "-oé",
        "-o1m",
        "-o+K",
        "-x0",
        "--he=yes",
        "--ver=yes",
        "-o --he",
        "-- --he",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("stdbuf {options} echo hidden"))
            .unwrap();
        assert_eq!(result.exit_code, 125, "{options}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.starts_with("stdbuf: "));
    }
    for options in [
        "-oL",
        "-o0 -e0",
        "-o18446744073709551615",
        "-o0Q",
        "-oK",
        "-oKB",
        "-oKiB",
        "-o' \t1'",
        "-o1k",
        "--out=L --in=0",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("stdbuf {options} echo ok")).unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {result:?}");
        assert_eq!(result.stdout, "ok\n");
    }
}

#[test]
fn stdbuf_is_external_and_discovers_external_commands() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("command -v stdbuf").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "stdbuf\n");
    for script in [
        "stdbuf -o0 missing-stdbuf-command",
        "myfn() { echo hidden; }; stdbuf -o0 myfn",
        "stdbuf -o0 cd /",
        "myfn() { echo hidden; }; export -f myfn; stdbuf -o0 myfn",
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.exit_code, 127, "{script}: {result:?}");
        assert_eq!(result.stdout, "");
    }
}

#[test]
fn stdbuf_information_and_missing_operands() {
    let (mut shell, _) = Shell::with_memory_fs();
    for option in [
        "--h",
        "--he",
        "--hel",
        "--help",
        "--v",
        "--ve",
        "--ver",
        "--version",
    ] {
        let result = shell.exec(&format!("stdbuf {option}")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(result.stdout.contains("stdbuf"));
        assert_eq!(result.stderr, "");
        assert_eq!(
            result.stdout.starts_with("Usage:"),
            "--help".starts_with(option)
        );
        assert!(!result.used_typescript_bridge);
    }
    for args in [
        "",
        "-o",
        "--output",
        "-o0",
        "--",
        "--unknown echo",
        "-é echo",
    ] {
        let result = shell.exec(&format!("stdbuf {args}")).unwrap();
        assert_eq!(result.exit_code, 125, "{args}: {result:?}");
        assert_eq!(result.stdout, "");
    }
}
