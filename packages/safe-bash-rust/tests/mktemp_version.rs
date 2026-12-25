use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn version_aliases_return_information_without_creating_entries() {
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

    // GNU coreutils 9.7/9.10 recorded success for these aliases and groups;
    // retain safe-bash's implementation branding. No host reference is run.
    for flags in ["--version", "-V", "-Vd", "-dV", "-tV"] {
        let result = shell.exec(&format!("mktemp {flags}")).unwrap();
        assert_eq!(result.exit_code, 0, "{flags}: {result:?}");
        assert_eq!(result.stderr, "", "{flags}");
        assert_eq!(
            result.stdout, "mktemp (safe-bash virtual implementation)\n",
            "{flags}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before, "{flags}");
    }

    shell.set_limits(ShellLimits {
        max_output_bytes: 1,
        ..Default::default()
    });
    assert!(
        shell
            .exec("mktemp -V")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    assert_eq!(fs.export_entries().unwrap(), before);
}

#[test]
fn version_letter_as_directory_argument_still_creates_a_file() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell.exec("mkdir V").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    for flags in ["-pV", "-p V"] {
        let result = shell.exec(&format!("mktemp {flags} file.XXXXXX")).unwrap();
        assert_eq!(result.exit_code, 0, "{flags}: {result:?}");
        assert_eq!(result.stderr, "");
        assert!(result.stdout.starts_with("V/file."), "{result:?}");
        assert!(!result.used_typescript_bridge);
        let stat = shell
            .exec(&format!("test -f {}", result.stdout.trim()))
            .unwrap();
        assert_eq!((stat.exit_code, stat.stderr.as_str()), (0, ""));
    }
}

#[test]
fn invalid_options_and_terminated_options_do_not_print_version() {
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
    for (flags, error) in [
        ("-v", "mktemp: invalid option -- 'v'\n"),
        ("-xV", "mktemp: invalid option -- 'x'\n"),
        ("-p", "mktemp: option requires an argument -- 'p'\n"),
        (
            "-- -V",
            "mktemp: template must contain at least three consecutive X characters in its last component\n",
        ),
    ] {
        let result = shell.exec(&format!("mktemp {flags}")).unwrap();
        assert_eq!(result.exit_code, 1, "{flags}: {result:?}");
        assert_eq!(result.stdout, "", "{flags}");
        assert_eq!(result.stderr, error, "{flags}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before, "{flags}");
    }
}
