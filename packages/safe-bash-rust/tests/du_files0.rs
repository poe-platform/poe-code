use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn native_files0_matches_recorded_gnu_cases_without_mutating_inputs() {
    // The first six cases are recorded GNU coreutils 9.10 status/stdout
    // controls; the rest check adjacent native behavior. No reference process
    // runs here: NativeOnly exercises Rust with the in-memory FUSE provider.
    for (input, code, stdout) in [
        ("", 0, ""),
        ("tree/a\\0", 0, "3\ttree/a\n"),
        ("tree/a\\0tree/a\\0", 0, "3\ttree/a\n"),
        (
            "tree/a\\0tree/missing\\0tree/z\\0",
            1,
            "3\ttree/a\n1\ttree/z\n",
        ),
        ("tree/a\\0\\0tree/z\\0", 1, "3\ttree/a\n1\ttree/z\n"),
        ("tree/a", 0, "3\ttree/a\n"),
        (
            "tree/a\\0tree/hard\\0tree/link\\0",
            0,
            "3\ttree/a\n1\ttree/link\n",
        ),
        (
            "-name\\0tree/line\\nname\\0",
            0,
            "2\t-name\n4\ttree/line\nname\n",
        ),
    ] {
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
            .exec(&format!(
                "mkdir tree; printf abc > tree/a; printf z > tree/z; \
             printf xx > ./-name; printf abcd > 'tree/line
name'; \
             chmod 644 tree/a tree/z; chmod 755 tree; \
             ln tree/a tree/hard; ln -s a tree/link; printf -- '{input}' > names"
            ))
            .unwrap();
        assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
        let before = fs.export_entries().unwrap();
        for script in [
            "du -b --files0-from=names",
            "du -b --files0-from - < names",
            "cat names | du -b --files0-from=-",
        ] {
            let result = shell.exec(script).unwrap();
            assert_eq!(
                result.exit_code, code,
                "{input:?}: {script}: {}",
                result.stderr
            );
            assert_eq!(result.stdout, stdout, "{input:?}: {script}");
            assert_eq!(result.stderr.is_empty(), code == 0, "{input:?}: {script}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(fs.export_entries().unwrap(), before, "{input:?}: {script}");
        }
    }
}

#[test]
fn files0_validates_sources_and_keeps_adjacent_options() {
    let (mut shell, fs) = Shell::with_memory_fs();
    assert_eq!(
        shell
            .exec("printf abc > a; printf x > ./-; printf 'a\\0a\\0' > names; printf -- '-\\0a\\0' > dash-names")
            .unwrap()
            .exit_code,
        0
    );
    let before = fs.export_entries().unwrap();
    for (script, code, stdout) in [
        ("du -b a", 0, "3\ta\n"),
        ("du -b --files0-from=dash-names", 0, "1\t-\n3\ta\n"),
        ("du -blc --files0-from=names", 0, "3\ta\n3\ta\n6\ttotal\n"),
        ("du -b0 --files0-from=names", 0, "3\ta\0"),
        ("du -b --exclude=a --files0-from=names", 0, ""),
        ("printf -- '-\\0a\\0' | du -b --files0-from=-", 1, "3\ta\n"),
        ("du -b --files0-from=missing", 1, ""),
        ("du -b --files0-from=", 1, ""),
        ("du -b --files0-from", 1, ""),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.exit_code, code, "{script}: {}", result.stderr);
        assert_eq!(result.stdout, stdout, "{script}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 0,
        ..Default::default()
    });
    let result = shell.exec("du --files0-from=missing a").unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(
        result.stderr.contains("cannot be combined"),
        "{}",
        result.stderr
    );
}

#[test]
fn files0_obeys_input_traversal_and_output_limits() {
    let (mut shell, fs) = Shell::with_memory_fs();
    assert_eq!(
        shell
            .exec("printf abc > a; printf 'a\\0' > names; printf '\\0\\0\\0\\0' > empty-names; printf '%0600d' 0 > long-name")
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
            "du -b --files0-from=names",
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_input_bytes: 1,
                ..Default::default()
            },
            "printf 'a\\0' | du -b --files0-from=-",
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_filesystem_operations: 1,
                ..Default::default()
            },
            "du -b --files0-from=names",
            "maxFileSystemOperations",
        ),
        (
            ShellLimits {
                max_output_bytes: 2,
                ..Default::default()
            },
            "du -b --files0-from=names",
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 40,
                ..Default::default()
            },
            "du -b --files0-from=empty-names",
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_memory_bytes: 1024,
                ..Default::default()
            },
            "du -b --files0-from=long-name",
            "Memory budget exceeded",
        ),
    ] {
        shell.set_limits(limits);
        let error = shell.exec(script).unwrap_err();
        assert!(error.contains(diagnostic), "{script}: {error}");
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn files0_preserves_names_across_stdin_chunks_and_keeps_provider_guards() {
    let (mut shell, fs) = Shell::with_memory_fs();
    assert_eq!(
        shell
            .exec("printf x > é; printf yz > �; printf yz > ÿ")
            .unwrap()
            .exit_code,
        0
    );
    let before = fs.export_entries().unwrap();
    let input = b"\xc3\xa9\0\xff\0\xc3\xa9\0";
    let result = shell
        .exec_with_stream(
            "du -bl --files0-from=-",
            input
                .iter()
                .map(|&byte| Ok(vec![byte]))
                .collect::<Vec<_>>()
                .into_iter(),
        )
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(result.stderr.contains("memory names must be UTF-8"));
    assert_eq!(
        safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
        b"1\t\xc3\xa9\n1\t\xc3\xa9\n"
    );
    assert!(!result.used_typescript_bridge);
    assert_eq!(fs.export_entries().unwrap(), before);

    shell.set_limits(ShellLimits {
        max_input_bytes: 2,
        ..Default::default()
    });
    let error = shell
        .exec_with_stream("du -b --files0-from=-", (0..10).map(|_| Ok(vec![0])))
        .unwrap_err();
    assert!(error.contains("maxInputBytes"), "{error}");
    assert_eq!(fs.export_entries().unwrap(), before);
}
