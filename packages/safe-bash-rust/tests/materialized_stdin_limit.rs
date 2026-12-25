use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn materialized_stdin_enforces_the_total_input_limit_across_chunks() {
    for input_limit in [1, 2] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.set_limits(ShellLimits {
            max_input_bytes: input_limit,
            ..Default::default()
        });
        let result = shell.exec_with_stream(
            r#"hexdump -v -e '1/1 "%02x"'"#,
            [Ok(vec![0x80]), Ok(vec![0xff])].into_iter(),
        );
        if input_limit == 1 {
            let error = result.expect_err("materialized input must obey maxInputBytes");
            assert!(error.contains("maxInputBytes"), "{error}");
        } else {
            let output = result.unwrap();
            assert_eq!(
                (
                    output.exit_code,
                    output.stdout.as_str(),
                    output.stderr.as_str()
                ),
                (0, "80ff", "")
            );
            assert!(!output.used_typescript_bridge);
        }
    }
}
