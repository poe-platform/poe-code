use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    )
}

#[test]
fn help_rejects_attached_values() {
    for option in ["--help=x", "--help=", "--hel=x"] {
        let result = shell().exec(&format!("shuf {option}")).unwrap();
        assert_eq!(result.exit_code, 1, "{option}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            "shuf: option '--help' doesn't allow an argument\nTry 'shuf --help' for more information.\n"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn version_rejects_attached_values() {
    for option in ["--version=x", "--version=", "--ver=x"] {
        let result = shell().exec(&format!("shuf {option}")).unwrap();
        assert_eq!(result.exit_code, 1, "{option}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            "shuf: option '--version' doesn't allow an argument\nTry 'shuf --help' for more information.\n"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn informational_options_without_values_succeed() {
    for (option, stdout) in [
        ("--help", include_str!("../src/commands/help/shuf.txt")),
        ("--hel", include_str!("../src/commands/help/shuf.txt")),
        (
            "--version",
            "shuf (virtual-bash, GNU coreutils 9.7 profile)\n",
        ),
        ("--ver", "shuf (virtual-bash, GNU coreutils 9.7 profile)\n"),
    ] {
        let result = shell().exec(&format!("shuf {option}")).unwrap();
        assert_eq!(result.exit_code, 0, "{option}: {result:?}");
        assert_eq!(result.stdout, stdout);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}
