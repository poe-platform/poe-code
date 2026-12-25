use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn information_after_t_exits_without_creating_entries() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let before = fs.export_entries().unwrap();

    // Recorded GNU coreutils 9.7/9.10 results: -t --help succeeds just like
    // plain --help. Keep the virtual implementation's text; run no host command.
    for information in ["--help", "--version"] {
        let expected = shell.exec(&format!("mktemp {information}")).unwrap();
        assert_eq!(expected.exit_code, 0);
        assert!(!expected.stdout.is_empty());
        assert_eq!(expected.stderr, "");
        assert!(!expected.used_typescript_bridge);
        if information == "--help" {
            assert!(expected.stdout.contains("\n  -t\n"));
        }
        for flags in ["-t", "-dt", "-tq", "-t file.XXX", "-t -p /missing"] {
            let command = format!("mktemp {flags} {information}");
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {result:?}");
            assert_eq!(result.stdout, expected.stdout, "{command}");
            assert_eq!(result.stderr, "", "{command}");
            assert!(!result.used_typescript_bridge, "{command}");
            assert_eq!(fs.export_entries().unwrap(), before, "{command}");
        }
    }
}

#[test]
fn information_after_t_respects_errors_terminators_and_option_arguments() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let before = fs.export_entries().unwrap();
    for (flags, diagnostic) in [
        ("-tx --help", "invalid option -- 'x'"),
        ("-t --unknown --help", "unrecognized option '--unknown'"),
        ("-t -p /missing -- --help", "failed to create"),
        ("-t -p --help file.XXX", "failed to create"),
    ] {
        let result = shell.exec(&format!("mktemp {flags}")).unwrap();
        assert_eq!(result.exit_code, 1, "{flags}: {result:?}");
        assert_eq!(result.stdout, "", "{flags}");
        assert!(result.stderr.contains(diagnostic), "{flags}: {result:?}");
        assert!(!result.used_typescript_bridge, "{flags}");
        assert_eq!(fs.export_entries().unwrap(), before, "{flags}");
    }
}

#[test]
fn help_as_suffix_after_t_still_creates_a_file() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("mktemp -t -p / --suffix --help file.XXX")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    let path = result.stdout.strip_suffix('\n').unwrap();
    let random = path
        .strip_prefix("/file.")
        .unwrap()
        .strip_suffix("--help")
        .unwrap();
    assert_eq!(random.len(), 3);
    assert!(random.bytes().all(|byte| byte.is_ascii_alphanumeric()));
    assert_eq!(shell.exec(&format!("test -f {path}")).unwrap().exit_code, 0);
}
