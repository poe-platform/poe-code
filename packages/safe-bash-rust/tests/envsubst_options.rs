use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn envsubst_lists_variables_with_grouped_and_canonical_flags() {
    for options in ["-vv", "-vvv", "-vv --", "-v -v", "-v", "--variables"] {
        let result = shell()
            .exec_with_options(
                &format!("envsubst {options} '$A ${{B}} $A'"),
                ExecOptions {
                    stdin: Some("$IGNORED".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {}", result.stderr);
        assert_eq!(result.stdout, "A\nB\nA\n", "{options}");
        assert_eq!(result.stderr, "", "{options}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn envsubst_help_and_version_follow_shared_precedence() {
    for (options, canonical) in [
        ("-h", "--help"),
        ("-V", "--version"),
        ("-vh", "--help"),
        ("-hh", "--help"),
        ("-hV", "--version"),
        ("-Vh", "--version"),
        ("-vVh", "--version"),
        ("-h -V", "--version"),
        ("-V -h", "--version"),
        ("--help --version", "--version"),
    ] {
        let expected = shell().exec(&format!("envsubst {canonical}")).unwrap();
        assert_eq!(expected.exit_code, 0);
        assert!(expected.stdout.starts_with(if canonical == "--help" {
            "Usage: envsubst"
        } else {
            "envsubst ("
        }));
        let result = shell().exec(&format!("envsubst {options}")).unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {}", result.stderr);
        assert_eq!(result.stdout, expected.stdout, "{options}");
        assert_eq!(result.stderr, "", "{options}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn envsubst_rejects_invalid_options_even_with_help_or_version() {
    for options in [
        "-vx",
        "-xv",
        "-hx",
        "-Vx",
        "-xV",
        "-vhx",
        "-h -x",
        "-V -x",
        "-x",
        "--invalid",
        "-h --bad",
        "-V --bad",
        "--bad -h",
        "--bad -V",
        "--help --bad",
        "--version --bad",
    ] {
        let result = shell().exec(&format!("envsubst {options}")).unwrap();
        assert_eq!(result.exit_code, 1, "{options}");
        assert_eq!(result.stdout, "", "{options}");
        assert!(result.stderr.contains("invalid option"), "{options}");
        assert!(!result.used_typescript_bridge, "{options}");
    }
}

#[test]
fn envsubst_preserves_option_terminator_and_substitution() {
    for (source, expected) in [
        ("envsubst -vv -- '-$A'", "A\n"),
        ("envsubst -- '-vv $A'", "alpha $B"),
        ("envsubst -- -vv", "$A $B"),
        ("envsubst", "alpha beta"),
        ("envsubst '$A'", "alpha $B"),
    ] {
        let result = shell()
            .exec_with_options(
                &format!("A=alpha B=beta {source}"),
                ExecOptions {
                    stdin: Some("$A $B".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{source}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{source}");
        assert_eq!(result.stderr, "", "{source}");
    }
}

#[test]
fn envsubst_grouped_variables_still_require_exactly_one_format() {
    for (source, message) in [
        ("envsubst -vv", "missing arguments"),
        ("envsubst -vv '$A' '$B'", "too many arguments"),
    ] {
        let result = shell().exec(source).unwrap();
        assert_eq!(result.exit_code, 1, "{source}");
        assert_eq!(result.stdout, "", "{source}");
        assert!(
            result.stderr.contains(message),
            "{source}: {}",
            result.stderr
        );
    }
}
