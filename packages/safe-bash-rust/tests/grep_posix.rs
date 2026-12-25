use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn grep_option_ordering_respects_posixly_correct_presence() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(&*fs, b"/a", b"hit\n", &Default::default())).unwrap();
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/patterns",
        b"hit\n",
        &Default::default(),
    ))
    .unwrap();

    // Recorded GNU grep output: POSIXLY_CORRECT makes trailing -n a filename.
    for posix in [Some(""), Some("1"), None] {
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                env: posix
                    .map(|value| ("POSIXLY_CORRECT".into(), value.into()))
                    .into_iter()
                    .collect(),
            },
        );
        for (args, posix_stdout, default_stdout, explicit_end) in [
            ("hit a -n", "a:hit\n", "1:hit\n", false),
            ("-e hit a -n", "a:hit\n", "1:hit\n", false),
            ("-f patterns a -n", "a:hit\n", "1:hit\n", false),
            ("-n hit a", "1:hit\n", "1:hit\n", false),
            ("-e hit -n a", "1:hit\n", "1:hit\n", false),
            ("-f patterns -n a", "1:hit\n", "1:hit\n", false),
            ("-- hit a -n", "a:hit\n", "a:hit\n", true),
            ("-e hit -- a -n", "a:hit\n", "a:hit\n", true),
            ("-e hit - -n", "(standard input):hit\n", "1:hit\n", false),
        ] {
            let script = format!("grep {args}");
            let result = shell
                .exec_with_options(
                    &script,
                    ExecOptions {
                        stdin: Some("hit\n".into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            let missing_file = explicit_end || posix.is_some() && args.ends_with(" -n");
            let context = format!("POSIXLY_CORRECT={posix:?}, {script}: {result:?}");
            assert_eq!(
                result.exit_code,
                if missing_file { 2 } else { 0 },
                "{context}"
            );
            assert_eq!(
                result.stdout.as_bytes(),
                if posix.is_some() {
                    posix_stdout.as_bytes()
                } else {
                    default_stdout.as_bytes()
                },
                "{context}"
            );
            if missing_file {
                assert!(result.stderr.contains("-n"), "{context}");
                assert!(
                    result.stderr.contains("no such file or directory"),
                    "{context}"
                );
            } else {
                assert_eq!(result.stderr, "", "{context}");
            }
            assert!(!result.used_typescript_bridge, "{context}");
        }
    }
}

#[test]
fn grep_aliases_observe_command_local_posix_environment() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(&*fs, b"/a", b"hit\n", &Default::default())).unwrap();
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for command in ["egrep", "fgrep", "rgrep", "zgrep", "zegrep", "zfgrep"] {
        let script = format!("POSIXLY_CORRECT= {command} hit a -n");
        let result = shell.exec(&script).unwrap();
        assert_eq!(result.exit_code, 2, "{script}: {result:?}");
        assert_eq!(result.stdout.as_bytes(), b"a:hit\n", "{script}");
        assert!(result.stderr.contains("-n"), "{script}: {result:?}");
        assert!(result.stderr.contains("ENOENT"), "{script}: {result:?}");
        assert!(!result.used_typescript_bridge, "{script}");
    }
}

#[test]
fn zgrep_information_scan_stops_at_posix_operands() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("POSIXLY_CORRECT= zgrep hit --help").unwrap();
    assert_eq!(result.exit_code, 2, "{result:?}");
    assert_eq!(result.stdout, "");
    assert!(result.stderr.contains("--help"), "{result:?}");
    assert!(result.stderr.contains("ENOENT"), "{result:?}");
    assert!(!result.used_typescript_bridge);
}
