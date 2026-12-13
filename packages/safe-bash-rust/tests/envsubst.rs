use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn envsubst_accepts_unique_long_option_prefixes() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (option, short, minimum_length) in [
        ("--variables", "-v", 4),
        ("--help", "-h", 3),
        ("--version", "-V", 4),
    ] {
        let full = shell
            .exec(&format!("envsubst {option} '$A ${{B}} $A'"))
            .unwrap();
        assert_eq!(full.exit_code, 0, "{option}: {full:?}");
        assert!(full.stderr.is_empty());
        assert!(!full.used_typescript_bridge);
        if option == "--variables" {
            assert_eq!(full.stdout, "A\nB\nA\n");
        }
        for prefix in (minimum_length..option.len())
            .map(|length| &option[..length])
            .chain([short])
        {
            let result = shell
                .exec(&format!("envsubst {prefix} '$A ${{B}} $A'"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{prefix}: {result:?}");
            assert_eq!(result.stdout, full.stdout, "{prefix}");
            assert_eq!(result.stderr, full.stderr, "{prefix}");
            assert!(!result.used_typescript_bridge, "{prefix}");
        }
    }
}

#[test]
fn envsubst_rejects_ambiguous_invalid_and_argument_taking_long_options() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for option in [
        "--v",
        "--unknown",
        "--variables-extra",
        "--versions",
        "--helps",
        "--var=value",
        "--ver=value",
        "--he=value",
        "--variables=value",
        "--version=value",
        "--help=value",
    ] {
        let result = shell.exec(&format!("envsubst {option} '$A'")).unwrap();
        assert_eq!(result.exit_code, 1, "{option}: {result:?}");
        assert_eq!(result.stdout, "", "{option}");
        assert!(!result.stderr.is_empty(), "{option}");
        assert!(!result.used_typescript_bridge, "{option}");
    }
}

#[test]
fn envsubst_prefixes_preserve_operands_and_option_terminator() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (script, status, stdout) in [
        ("envsubst --var", 1, ""),
        ("envsubst --var '$A' '$B'", 1, ""),
        ("envsubst --var -- '--ver $A'", 0, "A\n"),
        ("envsubst --variables -- '--var $A'", 0, "A\n"),
        (
            "printf '%s' '$A $B' | A=a B=b envsubst -- '--var $A'",
            0,
            "a $B",
        ),
        ("printf '%s' '$A $B' | A=a B=b envsubst", 0, "a b"),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.exit_code, status, "{script}: {result:?}");
        assert_eq!(result.stdout, stdout, "{script}");
        assert_eq!(result.stderr.is_empty(), status == 0, "{script}");
        assert!(!result.used_typescript_bridge, "{script}");
    }
}
