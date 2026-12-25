use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn od_suppresses_final_address_when_all_inputs_fail_to_open() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU od output; stdin must not replace failed file operands.
    for args in [
        "/missing",
        "/missing /also-missing",
        "-w 8",
        "--width 8",
        "-tx1 +3",
    ] {
        let command = format!("printf 'unused stdin' | od {args}");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 1, "{command}: {result:?}");
        assert_eq!(result.stdout, "", "{command}");
        assert!(result.stderr.contains("ENOENT"), "{command}: {result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn od_retains_final_address_for_successfully_opened_empty_input() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("touch /empty").unwrap().exit_code, 0);
    for args in [
        "/empty",
        "/missing /empty",
        "/empty /missing",
        "",
        "-",
        "/missing -",
        "- /missing",
        "-N0 /empty",
        "-N0",
    ] {
        let command = format!("od {args}");
        let result = shell.exec(&command).unwrap();
        assert_eq!(
            result.exit_code,
            i32::from(args.contains("/missing")),
            "{command}: {result:?}"
        );
        assert_eq!(result.stdout, "0000000\n", "{command}");
        if args.contains("/missing") {
            assert!(result.stderr.contains("ENOENT"), "{command}: {result:?}");
        } else {
            assert_eq!(result.stderr, "", "{command}");
        }
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn od_preserves_bounded_streams_after_a_missing_operand() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec_with_stream(
            "od -tx1 -N3 /missing -",
            [
                Ok(vec![b'A']),
                Ok(vec![b'B', b'C']),
                Err("must not read beyond count".into()),
            ]
            .into_iter(),
        )
        .unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(result.stdout, "0000000 41 42 43\n0000003\n");
    assert!(result.stderr.contains("ENOENT"), "{result:?}");
    assert!(!result.stderr.contains("must not read"), "{result:?}");
    assert!(!result.used_typescript_bridge);

    shell.set_limits(ShellLimits {
        max_input_bytes: 2,
        ..Default::default()
    });
    let error = shell
        .exec_with_stream(
            "od -tx1",
            [Ok(vec![b'A']), Ok(vec![b'B', b'C'])].into_iter(),
        )
        .unwrap_err();
    assert!(error.contains("maxInputBytes"), "{error}");
}
