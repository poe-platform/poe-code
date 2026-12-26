use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn large_repetitions_use_the_bounded_matcher() {
    let mut shell = Shell::new(Arc::new(MemoryVfs::new().fuse()), ShellOptions {
        mode: BackendMode::NativeOnly, ..Default::default()
    });
    let long = format!("{}\n", "a".repeat(1001));
    // Published rg admits these counts through its VM instead of rejecting
    // them at the delegated ERE limit of 1000.
    for (input, pattern, expected) in [
        (long.as_str(), "a{1001}", long.as_str()),
        ("a\n", "a{1001}", ""),
        ("a\n", "a{1001,}", ""),
        ("a\n", "a{1,1001}", "a\n"),
    ] {
        for flags in ["", "-a", "-P"] {
            let command = format!("rg {flags} '{pattern}'");
            let result = shell.exec_with_options(&command, ExecOptions { stdin: Some(input.into()), ..Default::default() }).unwrap();
            assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (i32::from(expected.is_empty()), expected, ""), "{command}");
            assert!(!result.used_typescript_bridge);
        }
    }
    for pattern in ["a{2,1}", "a{9007199254740992}", "a{99999999999999999}"] {
        let result = shell.exec(&format!("rg '{pattern}' /missing")).unwrap();
        assert_eq!(result.exit_code, 2);
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains("invalid ERE repetition bounds"), "{result:?}");
    }
}

#[test]
fn implicit_vm_repetitions_retain_work_limits() {
    let mut shell = Shell::new(Arc::new(MemoryVfs::new().fuse()), ShellOptions {
        mode: BackendMode::NativeOnly, ..Default::default()
    });
    shell.set_limits(ShellLimits { max_loop_iterations: 20, ..Default::default() });
    let result = shell.exec_with_options("rg -o '(a?){1001}'", ExecOptions {
        stdin: Some("a".repeat(50)), ..Default::default()
    });
    let error = match result {
        Err(error) => error,
        Ok(result) => {
            assert_ne!(result.exit_code, 0, "{result:?}");
            assert!(!result.used_typescript_bridge);
            result.stderr
        }
    };
    assert!(error.contains("maxLoopIterations"), "{error}");
}
