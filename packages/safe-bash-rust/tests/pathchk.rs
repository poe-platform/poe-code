use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn portable_path_lengths_match_recorded_gnu_diagnostics() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 0,
        ..Default::default()
    });
    // GNU coreutils 9.7 and 9.10 report a permitted length of 255 for both
    // the single-component and slash-separated 256-byte paths.
    for option in ["-p", "-pP", "-Pp", "--portability"] {
        for path in [
            "a".repeat(256),
            "x/".repeat(128),
            format!("{}x", "x/".repeat(128)),
            "é".repeat(128),
        ] {
            let result = shell
                .exec(&format!("pathchk {option} -- '{path}'"))
                .unwrap();
            assert_eq!(result.exit_code, 1, "{option}: {path}");
            assert_eq!(result.stdout, "");
            assert_eq!(
                result.stderr,
                format!(
                    "pathchk: limit 255 exceeded by length {} of file name '{path}'\n",
                    path.len()
                )
            );
            assert!(!result.used_typescript_bridge);
        }
        for path in ["x/".repeat(127), format!("{}x", "x/".repeat(127))] {
            let result = shell
                .exec(&format!("pathchk {option} -- '{path}'"))
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "", "")
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn portable_components_keep_the_fourteen_byte_limit() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for length in [14, 15] {
        let component = "a".repeat(length);
        let result = shell.exec(&format!("pathchk -p -- x/{component}")).unwrap();
        assert_eq!(result.stdout, "");
        if length == 14 {
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        } else {
            assert_eq!(result.exit_code, 1);
            assert_eq!(
                result.stderr,
                format!(
                    "pathchk: limit 14 exceeded by length 15 of file name component '{component}'\n"
                )
            );
        }
        assert!(!result.used_typescript_bridge);
    }
}
