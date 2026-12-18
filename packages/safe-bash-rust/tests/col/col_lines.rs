use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{Shell, ShellLimits};

#[test]
fn col_line_buffers_match_native_fixtures() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-col/src/lines-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    let string = |value: &Value| {
        let Value::String(value) = value else {
            panic!("string")
        };
        String::from_utf16(value).unwrap()
    };
    for case in cases {
        let Value::Array(args) = case.get("args").unwrap() else {
            panic!("args")
        };
        let args = args
            .iter()
            .map(|arg| format!("'{}'", string(arg).replace('\'', "'\\''")))
            .collect::<Vec<_>>()
            .join(" ");
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input",
            string(case.get("input").unwrap()).as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec(&format!("col {args} < /input")).unwrap();
        let name = string(case.get("name").unwrap());
        assert_eq!(result.exit_code, 0, "{name}: {result:?}");
        assert_eq!(result.stdout, string(case.get("stdout").unwrap()), "{name}");
        assert_eq!(result.stderr, string(case.get("stderr").unwrap()), "{name}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn col_validates_line_counts() {
    let (mut shell, _) = Shell::with_memory_fs();
    for args in [
        "-l",
        "--lines",
        "--lines=",
        "-l-1",
        "-l1.5",
        "-lno",
        "-l4294967296",
        "-l '1 '",
        "-lbad -l1",
    ] {
        assert_eq!(
            shell.exec(&format!("col {args}")).unwrap().exit_code,
            1,
            "{args}"
        );
    }
}

#[test]
fn col_releases_text_and_keeps_total_limits_across_read_boundaries() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let input = format!("{}é\u{8}Z\tX\n", "a".repeat(65535));
    // First multibyte character straddles a 64 KiB read, after an earlier flush.
    let input = format!("{}{}", "a\n".repeat(65536), input);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input",
        input.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("col -bl1 < /input").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        result.stdout,
        format!("{}{}Z\tX\n", "a\n".repeat(65536), "a".repeat(65535))
    );
    let input = "abcdef\n".repeat(180000);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input",
        input.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("col -l1 < /input").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, input);
    // Isolate the record cap from the independent working-memory allowance.
    shell.set_limits(ShellLimits {
        max_memory_bytes: 1024 * 1024 * 1024,
        ..Default::default()
    });
    assert_eq!(shell.exec("col -l200000 < /input").unwrap().exit_code, 1);
    shell.set_limits(ShellLimits {
        max_output_bytes: 1000,
        ..Default::default()
    });
    assert!(
        shell
            .exec("col -l1 < /input")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    shell.set_limits(ShellLimits {
        max_input_bytes: 1000,
        ..Default::default()
    });
    assert_eq!(shell.exec("col -l1 < /input").unwrap().exit_code, 1);
}
