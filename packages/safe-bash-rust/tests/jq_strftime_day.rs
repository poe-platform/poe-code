use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::collections::BTreeMap;
use std::sync::Arc;

fn assert_strftime(input: &str, format: &str, expected: &str) {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec_with_options(
            &format!(r#"jq -c 'strftime("{format}")'"#),
            ExecOptions {
                stdin: Some(input.into()),
                env: BTreeMap::from([("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())]),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{input} | {format}: {result:?}");
    assert_eq!(result.stdout, expected, "{input} | {format}");
    assert_eq!(result.stderr, "", "{input} | {format}");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn strftime_space_pads_single_digit_days() {
    // jq 1.8.2 expectations in C/UTC; no native jq invocation is needed.
    for (input, expected) in [
        ("0", "\" 1\"\n"),
        ("691200", "\" 9\"\n"),
        ("777600", "\"10\"\n"),
        ("-1", "\"31\"\n"),
        ("[1970,0,1,0,0,0,4,0]", "\" 1\"\n"),
        ("[1970,0,10,0,0,0,6,9]", "\"10\"\n"),
    ] {
        assert_strftime(input, "%e", expected);
    }
    assert_strftime("0", "%Y-%m-%e|%d|%%e", "\"1970-01- 1|01|%e\"\n");
}

#[test]
fn strftime_keeps_unknown_formats_literal() {
    assert_strftime("0", "%Q|%%|%", "\"%Q|%|%\"\n");
}
