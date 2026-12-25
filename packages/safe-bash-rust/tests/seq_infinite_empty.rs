use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn seq_empty_infinite_ranges_match_gnu_97_recorded_reference() {
    // Recorded GNU coreutils 9.7-3 results. Only empty ranges and bounded finite
    // controls are exercised; no host reference command or infinite output.
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let mut failures = Vec::new();
    for (args, expected) in [
        ("inf 1", ""),
        ("+INF 1", ""),
        ("infinity 1", ""),
        ("1 -inf", ""),
        ("1 -INFINITY", ""),
        ("1 -1 inf", ""),
        ("-inf -1 1", ""),
        ("-f '%g' inf 1", ""),
        ("2 1", ""),
        ("1 -1 2", ""),
        ("1 3", "1\n2\n3\n"),
        ("3 -1 1", "3\n2\n1\n"),
    ] {
        let result = shell.exec(&format!("seq {args}")).unwrap();
        assert!(!result.used_typescript_bridge);
        if (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str(),
        ) != (0, expected, "")
        {
            failures.push(format!("{args}: {result:?}; expected {expected:?}"));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn seq_empty_infinite_ranges_still_validate_operands_and_format() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (args, diagnostic) in [
        ("inf NaN 1", "invalid floating point argument"),
        ("NaN -inf", "invalid floating point argument"),
        ("inf invalid", "invalid floating point argument"),
        ("infinityx 1", "invalid floating point argument"),
        ("'inf ' 1", "invalid floating point argument"),
        ("inf 0 1", "invalid Zero increment value"),
        ("-f literal inf 1", "has no % directive"),
        ("-w -f '%g' inf 1", "format string may not be specified"),
    ] {
        let result = shell.exec(&format!("seq {args}")).unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            (result.exit_code, result.stdout.as_str()),
            (1, ""),
            "{args}"
        );
        assert!(result.stderr.contains(diagnostic), "{args}: {result:?}");
    }
}
