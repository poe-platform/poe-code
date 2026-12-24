use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn numfmt_renders_large_left_and_right_widths_exactly() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // GNU coreutils 9.7 numfmt/fmt-15: 100005 bytes, including the newline.
    for width in [3_usize, 8, 65_535, 65_536, 100_000] {
        for left in [false, true] {
            let sign = if left { "-" } else { "" };
            let spaces = " ".repeat(width.saturating_sub(4));
            let padded = if left {
                format!("4.2k{spaces}")
            } else {
                format!("{spaces}4.2k")
            };
            for (options, expected) in [
                (
                    format!("--format --%{sign}{width}f--"),
                    format!("--{padded}--\n"),
                ),
                (format!("--padding={sign}{width}"), format!("{padded}\n")),
            ] {
                shell.set_limits(ShellLimits {
                    max_output_bytes: expected.len(),
                    ..Default::default()
                });
                let command = format!("numfmt {options} --to=si 4200");
                let result = shell.exec(&command).unwrap();
                assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
                assert_eq!(result.stdout.as_bytes(), expected.as_bytes(), "{command}");
                assert_eq!(result.stderr, "", "{command}");
                assert!(!result.used_typescript_bridge);
            }
        }
    }
}

#[test]
fn numfmt_rejects_widths_over_the_output_budget_without_unwinding() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 128,
        ..Default::default()
    });
    for width in [129, 100_000, i64::MAX] {
        for sign in ["", "-"] {
            for options in [
                format!("--format --%{sign}{width}f--"),
                format!("--padding={sign}{width}"),
            ] {
                let error = shell
                    .exec(&format!("numfmt {options} --to=si 4200"))
                    .unwrap_err();
                assert!(error.contains("maxOutputBytes"), "{options}: {error}");
                assert!(error.len() <= 128, "{error}");
                // A resource-limit error must leave the host usable.
                assert_eq!(shell.exec("numfmt --to=si 4200").unwrap().stdout, "4.2k\n");
            }
        }
    }
}

#[test]
fn numfmt_preserves_large_automatic_padding() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let spaces = " ".repeat(99_996);
    let command = format!("numfmt --to=si '{spaces}4200'");
    shell.set_limits(ShellLimits {
        max_output_bytes: 100_001,
        ..Default::default()
    });
    let result = shell.exec(&command).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, format!("{spaces}4.2k\n"));
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    shell.set_limits(ShellLimits {
        max_output_bytes: 128,
        ..Default::default()
    });
    let error = shell.exec(&command).unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
    assert!(error.len() <= 128, "{error}");
}
