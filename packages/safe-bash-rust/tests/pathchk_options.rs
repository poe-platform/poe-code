use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn portability_prefixes_enable_both_checks() {
    let mut shell = shell();
    // GNU coreutils 9.7 and 9.10 both return (0, "", "") for --porta a,
    // with and without POSIXLY_CORRECT.
    for environment in ["unset POSIXLY_CORRECT;", "POSIXLY_CORRECT=1"] {
        for option in [
            "--porta",
            "--p",
            "--po",
            "--por",
            "--port",
            "--portab",
            "--portabi",
            "--portabil",
            "--portabili",
            "--portabilit",
            "--portability",
            "-pP",
            "-Pp",
            "-ppPP",
        ] {
            for (operand, exit_code, diagnostic) in [
                ("a", 0, ""),
                ("'a b'", 1, "character"),
                ("a/-b", 1, "leading '-'"),
                ("''", 1, "empty file name"),
            ] {
                let script = format!("{environment} pathchk {option} {operand}");
                let result = shell.exec(&script).unwrap();
                assert_eq!(result.exit_code, exit_code, "{script}: {result:?}");
                assert_eq!(result.stdout, "", "{script}");
                if exit_code == 0 {
                    assert_eq!(result.stderr, "", "{script}");
                } else {
                    assert!(result.stderr.contains(diagnostic), "{script}: {result:?}");
                }
                assert!(!result.used_typescript_bridge, "{script}");
            }
        }
    }
}

#[test]
fn help_and_version_accept_unique_prefixes() {
    let mut shell = shell();
    for (option, output) in [("--help", "Usage: pathchk"), ("--version", "pathchk (")] {
        let full = shell.exec(&format!("pathchk {option}")).unwrap();
        assert!(full.stdout.starts_with(output));
        for length in 3..option.len() {
            let result = shell
                .exec(&format!("pathchk {}", &option[..length]))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, full.stdout);
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn options_end_at_the_first_operand_or_terminator() {
    let mut shell = shell();
    for environment in ["unset POSIXLY_CORRECT;", "POSIXLY_CORRECT=1"] {
        for args in [
            "a --porta 'a b'",
            "a --portability 'a b'",
            "a --unknown",
            "a --porta=value",
            "a --help",
            "a --version",
            "- --porta 'a b'",
            "-- --porta 'a b'",
            "-- --help",
        ] {
            let script = format!("{environment} pathchk {args}");
            let result = shell.exec(&script).unwrap();
            assert_eq!(result.exit_code, 0, "{script}: {result:?}");
            assert_eq!(result.stdout, "", "{script}");
            assert_eq!(result.stderr, "", "{script}");
            assert!(!result.used_typescript_bridge, "{script}");
        }
    }
}

#[test]
fn invalid_options_attached_values_and_missing_operands_still_fail() {
    let mut shell = shell();
    for args in [
        "--unknown a",
        "--portabilityx a",
        "--porta=value a",
        "--portability=value a",
        "--p= a",
        "--h=value",
        "--v=value",
        "-x a",
        "--porta",
        "--",
    ] {
        let result = shell.exec(&format!("pathchk {args}")).unwrap();
        assert_eq!(result.exit_code, 1, "{args}: {result:?}");
        assert_eq!(result.stdout, "", "{args}");
        assert!(!result.stderr.is_empty(), "{args}");
        assert!(!result.used_typescript_bridge, "{args}");
    }
}
