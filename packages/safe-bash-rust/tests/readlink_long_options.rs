use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec("touch /file; ln -s file /link; ln -s file /--canonicalize-e; ln -s file /--no-n; ln -s file /-")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    assert!(setup.stderr.is_empty(), "{setup:?}");
    shell
}

#[test]
fn readlink_accepts_every_unique_data_option_prefix_and_full_spelling() {
    let mut shell = shell();
    for (full, shortest, stdout) in [
        ("--canonicalize", "--canonicalize", "/file\n"),
        ("--canonicalize-existing", "--canonicalize-e", "/file\n"),
        ("--canonicalize-missing", "--canonicalize-m", "/file\n"),
        ("--no-newline", "--n", "file"),
        ("--quiet", "--q", "file\n"),
        ("--silent", "--s", "file\n"),
        ("--zero", "--z", "file\0"),
        ("--verbose", "--verb", "file\n"),
    ] {
        for length in shortest.len()..=full.len() {
            let option = &full[..length];
            let result = shell.exec(&format!("readlink {option} /link")).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, stdout, ""),
                "{option}"
            );
            assert!(!result.used_typescript_bridge, "{option}");
        }
    }
}

#[test]
fn readlink_prefixes_preserve_last_canonicalization_option() {
    let mut shell = shell();
    for (options, status, stdout) in [
        ("--canonicalize-e -m", 0, "/missing/leaf\n"),
        ("-e --canonicalize-m", 0, "/missing/leaf\n"),
        (
            "--canonicalize-m --canonicalize-e --canonicalize-m",
            0,
            "/missing/leaf\n",
        ),
        ("--canonicalize-m -e", 1, ""),
        ("-m --canonicalize-e", 1, ""),
        ("--canonicalize-m --canonicalize", 1, ""),
    ] {
        for args in [
            format!("{options} /missing/leaf"),
            format!("/missing/leaf {options}"),
        ] {
            let result = shell.exec(&format!("readlink {args}")).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (status, stdout, ""),
                "{args}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn readlink_prefixes_preserve_last_diagnostic_option() {
    let mut shell = shell();
    for quiet in ["--q", "--qu", "--quiet", "--s", "--silent"] {
        for (options, verbose) in [
            (format!("--verb {quiet}"), false),
            (format!("{quiet} --verb"), true),
        ] {
            let result = shell.exec(&format!("readlink {options} /missing")).unwrap();
            assert_eq!(result.exit_code, 1, "{options}: {result:?}");
            assert_eq!(result.stdout, "", "{options}");
            assert_eq!(
                result.stderr.starts_with("readlink: "),
                verbose,
                "{options}"
            );
            if !verbose {
                assert!(result.stderr.is_empty(), "{options}");
            }
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn readlink_returns_status_one_for_invalid_options() {
    let mut shell = shell();
    for option in [
        "-x",
        "-nx",
        "-qZ",
        "--c",
        "--can",
        "--canonicalize-",
        "--v",
        "--ve",
        "--ver",
        "--unknown",
        "--no-newlines",
        "--no-n=value",
        "--quiet=value",
        "--canonicalize-e=value",
    ] {
        let result = shell.exec(&format!("readlink {option} /link")).unwrap();
        assert_eq!(result.exit_code, 1, "{option}: {result:?}");
        assert_eq!(result.stdout, "", "{option}");
        assert!(!result.stderr.is_empty(), "{option}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn readlink_preserves_operands_and_option_terminator() {
    let mut shell = shell();
    for (args, stdout) in [
        ("/link", "file\n"),
        ("/link --no-n", "file"),
        ("/link --canonicalize-e", "/file\n"),
        ("-- --canonicalize-e --no-n -", "file\nfile\nfile\n"),
        ("-", "file\n"),
    ] {
        let result = shell.exec(&format!("readlink {args}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, stdout, ""),
            "{args}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn readlink_returns_status_one_for_missing_operands() {
    let mut shell = shell();
    for args in [
        "",
        "--",
        "-f",
        "-q",
        "--silent",
        "--canonicalize-existing --",
    ] {
        let result = shell.exec(&format!("readlink {args}")).unwrap();
        assert_eq!(result.exit_code, 1, "{args}: {result:?}");
        assert_eq!(result.stdout, "", "{args}");
        assert!(
            result.stderr.contains("missing operand"),
            "{args}: {result:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
