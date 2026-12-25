use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn file_information_stops_before_later_options_and_namefiles() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );

    // Recorded file/libmagic 5.45 results for --help, --version, or -v then --nonesuch:
    // exit 0, empty stderr, and help/version stdout. Banner text is runtime-specific.
    for action in ["--help", "--version", "-v", "-bv"] {
        for tail in [
            "--nonesuch",
            "-f /missing-namefile",
            "--files-from=/missing-namefile",
            "-f",
        ] {
            let script = format!("file {action} {tail}");
            let result = shell.exec(&script).unwrap();
            assert_eq!(result.exit_code, 0, "{script}: {}", result.stderr);
            assert_eq!(result.stderr, "", "{script}");
            if action == "--help" {
                assert!(result.stdout.starts_with("Usage: file "), "{script}");
            } else {
                assert_eq!(result.stdout, "file (virtual-bash-file-v1)\n", "{script}");
            }
            assert!(!result.used_typescript_bridge, "{script}");
        }
    }
}

#[test]
fn file_first_information_action_wins_even_in_a_short_option_group() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (options, help) in [
        ("--help --version", true),
        ("--help -v", true),
        ("--version --help", false),
        ("-v --help", false),
        ("-bvQ --help", false),
    ] {
        let result = shell.exec(&format!("file {options}")).unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{options}");
        if help {
            assert!(result.stdout.starts_with("Usage: file "), "{options}");
        } else {
            assert_eq!(result.stdout, "file (virtual-bash-file-v1)\n", "{options}");
        }
        assert!(!result.used_typescript_bridge, "{options}");
    }
}

#[test]
fn file_information_respects_earlier_errors_and_option_boundaries() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (options, exit_code) in [
        ("--nonesuch --help", 2),
        ("--nonesuch -v", 2),
        ("-Qv", 2),
        ("-f /missing-namefile --help", 1),
        ("-f /missing-namefile -v", 1),
        ("--help=value", 2),
        ("--version=value", 2),
    ] {
        let result = shell.exec(&format!("file {options}")).unwrap();
        assert_eq!(result.exit_code, exit_code, "{options}");
        assert_eq!(result.stdout, "", "{options}");
        assert!(!result.stderr.is_empty(), "{options}");
        assert!(!result.used_typescript_bridge, "{options}");
    }
    for name in ["--help", "--version", "-v"] {
        let result = shell
            .exec(&format!("printf 'hello\\n' >{name}; file -b -- {name}"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{name}");
        assert_eq!(result.stderr, "", "{name}");
        assert_eq!(result.stdout, "ASCII text\n", "{name}");
        assert!(!result.used_typescript_bridge, "{name}");
    }
}
