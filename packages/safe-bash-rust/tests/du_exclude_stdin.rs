use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn native_stdin_exclusions_match_recorded_gnu_controls() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec(
            "mkdir tree; printf abc > tree/a; printf z > tree/z; \
         chmod 644 tree/a tree/z; chmod 755 tree; \
         ln tree/a tree/hard; ln -s a tree/link; \
         printf 'a\\n' > patterns",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    // Recorded GNU coreutils 9.10 regression: stdin "a\n" excludes tree/a.
    let result = shell.exec("printf 'a\\n' | du -b -X - tree/a").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "", "")
    );
    assert!(!result.used_typescript_bridge);
    assert_eq!(fs.export_entries().unwrap(), before);

    // A literal '-' file must only be read when selected as './-'.
    assert_eq!(shell.exec("printf 'z\\n' > ./-").unwrap().exit_code, 0);
    let before = fs.export_entries().unwrap();
    // Adjacent controls use the same fixed bytes; no reference tool runs here.
    for (script, code, stdout) in [
        ("printf 'a\\n' | du -b -X - tree/a", 0, ""),
        ("du -b --exclude-from=- tree/a < patterns", 0, ""),
        ("du -b -X- tree/a < patterns", 0, ""),
        ("printf a | du -b -X - tree/a tree/z", 0, "1\ttree/z\n"),
        ("printf '' | du -b -X - tree/a", 0, "3\ttree/a\n"),
        ("printf 'absent\\n' | du -b -X - tree/a", 0, "3\ttree/a\n"),
        ("du -b -X patterns tree/a tree/z", 0, "1\ttree/z\n"),
        ("du -b -X ./- tree/a tree/z", 0, "3\ttree/a\n"),
        ("du -b -X - -X ./- tree/a tree/z < patterns", 0, ""),
        ("du -b -X - -X - tree/a tree/z < patterns", 0, "1\ttree/z\n"),
        (
            "printf 'a\\nhard\\n' | du -b -X - tree/a tree/hard tree/link",
            0,
            "1\ttree/link\n",
        ),
        ("printf 'missing\\n' | du -b -X - tree/missing", 0, ""),
        ("du -b -X missing tree/a", 1, ""),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.exit_code, code, "{script}: {}", result.stderr);
        assert_eq!(result.stdout, stdout, "{script}");
        assert_eq!(result.stderr.is_empty(), code == 0, "{script}");
        assert!(!result.used_typescript_bridge, "{script}");
        assert_eq!(fs.export_entries().unwrap(), before, "{script}");
    }
    let result = shell
        .exec_with_stream(
            "du -b -X - tree/a tree/z",
            [Ok(b"a".to_vec()), Ok(b"\n".to_vec())].into_iter(),
        )
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "1\ttree/z\n", "")
    );
    assert!(!result.used_typescript_bridge);
    assert_eq!(fs.export_entries().unwrap(), before);
}

#[test]
fn stdin_exclusions_preserve_input_traversal_and_output_limits() {
    let (mut shell, fs) = Shell::with_memory_fs();
    assert_eq!(
        shell
            .exec("mkdir tree; printf abc > tree/a; printf 'absent\\n' > patterns")
            .unwrap()
            .exit_code,
        0
    );
    let before = fs.export_entries().unwrap();
    for (limits, script, diagnostic) in [
        (
            ShellLimits {
                max_input_bytes: 1,
                ..Default::default()
            },
            "du -b -X - tree/a < patterns",
            "file too large",
        ),
        (
            ShellLimits {
                max_input_bytes: 1,
                ..Default::default()
            },
            "printf 'absent\\n' | du -b -X - tree/a",
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_filesystem_operations: 1,
                ..Default::default()
            },
            "printf 'absent\\n' | du -ab -X - tree",
            "maxFileSystemOperations",
        ),
        (
            ShellLimits {
                max_output_bytes: 2,
                ..Default::default()
            },
            "du -b -X - tree/a < patterns",
            "maxOutputBytes",
        ),
    ] {
        shell.set_limits(limits);
        let error = match shell.exec(script) {
            Err(error) => error,
            Ok(result) => {
                assert_eq!(result.exit_code, 1, "{script}");
                assert_eq!(result.stdout, "", "{script}");
                assert!(!result.used_typescript_bridge);
                result.stderr
            }
        };
        assert!(error.contains(diagnostic), "{script}: {error}");
        assert_eq!(fs.export_entries().unwrap(), before, "{script}");
    }
    shell.set_limits(ShellLimits {
        max_input_bytes: 1,
        ..Default::default()
    });
    let error = shell
        .exec_with_stream(
            "du -b -X - tree/a",
            [Ok(b"a".to_vec()), Ok(b"\n".to_vec())].into_iter(),
        )
        .unwrap_err();
    assert!(error.contains("maxInputBytes"), "{error}");
    assert_eq!(fs.export_entries().unwrap(), before);
}
