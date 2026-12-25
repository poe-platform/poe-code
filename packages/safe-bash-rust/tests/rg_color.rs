use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn forced_color_matches_recorded_ripgrep_bytes() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/a",
        b"hit hit\n",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded ripgrep output: bold red matches, magenta paths, green line
    // numbers, and reset-only column/byte offsets. Never invoke a host command.
    let hit = "\x1b[0m\x1b[1m\x1b[31mhit\x1b[0m";
    let path = "\x1b[0m\x1b[35ma\x1b[0m";
    let line = "\x1b[0m\x1b[32m1\x1b[0m";
    for (args, expected, code) in [
        ("--color=always hit a", format!("{hit} {hit}\n"), 0),
        (
            "--color=always --vimgrep hit a",
            format!(
                "{path}:{line}:\x1b[0m1\x1b[0m:{hit} hit\n{path}:{line}:\x1b[0m5\x1b[0m:hit {hit}\n"
            ),
            0,
        ),
        (
            "--color always -Hn hit a",
            format!("{path}:{line}:{hit} {hit}\n"),
            0,
        ),
        (
            "--color=always -Hnb --column hit a",
            format!("{path}:{line}:\x1b[0m1\x1b[0m:\x1b[0m0\x1b[0m:{hit} {hit}\n"),
            0,
        ),
        (
            "--color=always -Hnbo --column hit a",
            format!(
                "{path}:{line}:\x1b[0m1\x1b[0m:\x1b[0m0\x1b[0m:{hit}\n{path}:{line}:\x1b[0m5\x1b[0m:\x1b[0m4\x1b[0m:{hit}\n"
            ),
            0,
        ),
        (
            "--color=always -Hn --heading hit a",
            format!("{path}\n{line}:{hit} {hit}\n"),
            0,
        ),
        (
            "--color=always -H0 hit a",
            format!("{path}\0{hit} {hit}\n"),
            0,
        ),
        ("--color=always -Hc hit a", format!("{path}:1\n"), 0),
        ("--color=always -l hit a", format!("{path}\n"), 0),
        ("--color=always --files a", format!("{path}\n"), 0),
        ("--color=never -Hn hit a", "a:1:hit hit\n".into(), 0),
        ("--color=auto -Hn hit a", "a:1:hit hit\n".into(), 0),
        ("--color=ansi hit a", format!("{hit} {hit}\n"), 0),
        (
            "--color=never --color=always hit a",
            format!("{hit} {hit}\n"),
            0,
        ),
        (
            "--color=always hit a a",
            format!("{path}:{hit} {hit}\n{path}:{hit} {hit}\n"),
            0,
        ),
        (
            "--color=always -I hit a a",
            format!("{hit} {hit}\n{hit} {hit}\n"),
            0,
        ),
        ("--color=always --color=never hit a", "hit hit\n".into(), 0),
        ("--color=always absent a", String::new(), 1),
        ("--color=always -q hit a", String::new(), 0),
    ] {
        let result = shell.exec(&format!("rg {args}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (code, expected.as_str(), ""),
            "{args}"
        );
        assert!(!result.used_typescript_bridge, "{args}");
    }
    let invalid = shell.exec("rg --color=maybe hit a").unwrap();
    assert_eq!(invalid.exit_code, 2);
    assert!(invalid.stdout.is_empty());
    assert!(invalid.stderr.contains("color"));

    for (args, input, expected) in [
        (
            "-n -C1 hit",
            "before\nhit hit\nafter\n",
            format!(
                "{line}-before\n\x1b[0m\x1b[32m2\x1b[0m:{hit} {hit}\n\x1b[0m\x1b[32m3\x1b[0m-after\n"
            ),
        ),
        (
            "-n -v -C1 hit",
            "before\nhit hit\nafter\n",
            format!(
                "{line}:before\n\x1b[0m\x1b[32m2\x1b[0m-{hit} {hit}\n\x1b[0m\x1b[32m3\x1b[0m:after\n"
            ),
        ),
        ("--trim hit", "  é hit hit\n", format!("é {hit} {hit}\n")),
        (
            "--trim -nbo --column hit",
            "  é hit hit\n",
            format!(
                "{line}:\x1b[0m6\x1b[0m:\x1b[0m5\x1b[0m:{hit}\n{line}:\x1b[0m10\x1b[0m:\x1b[0m9\x1b[0m:{hit}\n"
            ),
        ),
        (
            "--trim -r '[$0]' hit",
            "  é hit hit\n",
            "é \x1b[0m\x1b[1m\x1b[31m[hit]\x1b[0m \x1b[0m\x1b[1m\x1b[31m[hit]\x1b[0m\n".into(),
        ),
        (
            "-M5 hit",
            "hit hit\n",
            "[Omitted long line with 2 matches]\n".into(),
        ),
        ("'^'", "hit\n", "hit\n".into()),
        ("--null-data hit", "hit\0", format!("{hit}\0")),
        ("--crlf hit", "hit\r\n", format!("{hit}\r\n")),
        ("-U 'hit\nhit'", "hit\nhit\n", format!("{hit}\n{hit}\n")),
        (
            "-U -nbo --column 'hit\nhit'",
            "xxhit\nhitzz\n",
            format!(
                "{line}:\x1b[0m3\x1b[0m:\x1b[0m2\x1b[0m:{hit}\n\x1b[0m\x1b[32m2\x1b[0m:\x1b[0m3\x1b[0m:\x1b[0m2\x1b[0m:{hit}\n"
            ),
        ),
        (
            "-U -nb --column -r 'X\nY' 'hit\nhit'",
            "xxhit\nhitzz\n",
            format!(
                "{line}:\x1b[0m3\x1b[0m:\x1b[0m0\x1b[0m:xx\x1b[0m\x1b[1m\x1b[31mX\x1b[0m\n\x1b[0m\x1b[32m2\x1b[0m:\x1b[0m3\x1b[0m:\x1b[0m4\x1b[0m:\x1b[0m\x1b[1m\x1b[31mY\x1b[0mzz\n"
            ),
        ),
    ] {
        let result = shell
            .exec_with_options(
                &format!("rg --color=always {args} -"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected.as_str(), ""),
            "{args}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn forced_color_preserves_json_and_resource_limits() {
    use safe_bash_rust::{CancellationToken, ShellLimits};
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let json = shell
        .exec("printf 'hit\\n' | rg --color=always --json hit")
        .unwrap();
    assert_eq!(json.exit_code, 0);
    assert!(!json.stdout.contains('\x1b'));
    assert!(
        json.stdout
            .lines()
            .all(|line| serde_json::from_str::<serde_json::Value>(line).is_ok())
    );
    assert_eq!(shell.exec("printf 'hit\\n' > input").unwrap().exit_code, 0);

    shell.set_limits(ShellLimits {
        max_output_bytes: 8,
        ..Default::default()
    });
    let error = shell
        .exec_with_options(
            "rg --color=always hit",
            ExecOptions {
                stdin: Some("hit\n".into()),
                ..Default::default()
            },
        )
        .unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");

    for failure in ["input", "cancel"] {
        let mut limits = ShellLimits::default();
        match failure {
            "input" => limits.max_input_bytes = 1,
            _ => (),
        }
        shell.set_limits(limits);
        let token = CancellationToken::new();
        if failure == "cancel" {
            token.cancel();
        }
        let error = shell
            .exec_cancellable("rg --color=always hit input", ExecOptions::default(), token)
            .expect_err(failure);
        let message = match failure {
            "input" => "maxInputBytes",
            _ => "cancelled",
        };
        assert!(error.contains(message), "{failure}: {error}");
    }
}
