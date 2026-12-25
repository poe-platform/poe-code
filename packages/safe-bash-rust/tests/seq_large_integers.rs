use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn seq_exact_integers_match_gnu_97_recorded_reference() {
    // GNU coreutils v9.7 tests/seq/seq.pl: long-1 and long-leading-zeros1.
    // https://github.com/coreutils/coreutils/blob/v9.7/tests/seq/seq.pl
    // Recorded expectations only; maintained tests never invoke host seq.
    let first = "9".repeat(81);
    let middle = format!("1{}", "0".repeat(81));
    let last = format!("1{}1", "0".repeat(80));
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (args, expected) in [
        (
            format!("{first} {last}"),
            format!("{first}\n{middle}\n{last}\n"),
        ),
        ("000 2".into(), "0\n1\n2\n".into()),
        (
            format!("-s, 000{first} 0002 00{last}"),
            format!("{first},{last}\n"),
        ),
        (format!("{last} {first}"), String::new()),
        (format!("{first} {first}"), format!("{first}\n")),
        ("98 200 500".into(), "98\n298\n498\n".into()),
        ("3".into(), "1\n2\n3\n".into()),
    ] {
        let result = shell.exec(&format!("seq {args}")).unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            (result.exit_code, result.stdout, result.stderr),
            (0, expected, String::new()),
            "{args}"
        );
    }
}

#[test]
fn seq_large_integer_output_is_admitted_before_allocation() {
    let first = "9".repeat(81);
    let last = format!("1{}1", "0".repeat(80));
    let expected = format!("{first}\n1{}\n{last}\n", "0".repeat(81));
    for limit in [expected.len() - 1, expected.len()] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(ShellLimits {
            max_output_bytes: limit,
            ..Default::default()
        });
        let result = shell.exec(&format!("seq {first} {last}"));
        if limit == expected.len() {
            let result = result.unwrap();
            assert_eq!(
                (result.exit_code, result.stdout, result.stderr),
                (0, expected.clone(), String::new())
            );
        } else {
            let error = match result {
                Ok(result) => {
                    assert_ne!(result.exit_code, 0);
                    result.stderr
                }
                Err(error) => error,
            };
            assert!(error.contains("maxOutputBytes"), "{error}");
        }
    }
}

#[test]
fn seq_large_integers_use_virtual_redirection() {
    let first = "9".repeat(81);
    let last = format!("1{}1", "0".repeat(80));
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec(&format!(
            "seq {first} {last} > /range && cat /range && rm /range"
        ))
        .unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        (result.exit_code, result.stdout, result.stderr),
        (
            0,
            format!("{first}\n1{}\n{last}\n", "0".repeat(81)),
            String::new()
        )
    );
}

#[test]
fn seq_large_integers_respect_cancellation() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let token = safe_bash_rust::CancellationToken::new();
    token.cancel();
    let error = shell
        .exec_cancellable(
            &format!("seq {} {}", "9".repeat(81), "1".repeat(82)),
            Default::default(),
            token,
        )
        .unwrap_err();
    assert_eq!(error, "Execution aborted: cancelled");
}
