use safe_bash_rust::vfs::fuse_runtime::{mkdir_fuse_path, run_fuse_future, symlink_fuse_path};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell_with_chain(length: usize, target: &str) -> Shell {
    let fs = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &fs.fuse(),
        b"/workspace",
        &Default::default(),
    ))
    .unwrap();
    for index in 0..length {
        let next = if index + 1 == length {
            target.to_owned()
        } else {
            format!("h{}", index + 1)
        };
        run_fuse_future(symlink_fuse_path(
            &fs.fuse(),
            next.as_bytes(),
            format!("/workspace/h{index}").as_bytes(),
            &Default::default(),
        ))
        .unwrap();
    }
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/workspace".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec("mkdir -p /workspace/dir; printf body > file")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    shell
}

// Recorded GNU coreutils 9.7/9.10 physical-canonicalization results: acyclic
// chains of 40, 41 and 65 links resolve to the same bytes as a direct operand.
#[test]
fn physical_canonicalization_resolves_long_chains() {
    for length in [40, 41, 65] {
        for target in ["file", "/workspace/file", "dir", "missing", "missing/leaf"] {
            let mut shell = shell_with_chain(length, target);
            for (command, mode) in [
                ("readlink -f", 'f'),
                ("readlink -e", 'e'),
                ("readlink -m", 'm'),
                ("realpath", 'f'),
                ("realpath -P", 'f'),
                ("realpath -e", 'e'),
                ("realpath -m", 'm'),
            ] {
                for suffix in ["", "/"] {
                    let script = format!("{command} h0{suffix}");
                    let result = shell.exec(&script).unwrap();
                    let missing = target.starts_with("missing");
                    let succeeds = mode == 'm'
                        || (!missing || (mode == 'f' && target == "missing"))
                            && (suffix.is_empty() || missing || target == "dir");
                    assert_eq!(
                        result.exit_code,
                        i32::from(!succeeds),
                        "{length} -> {target}: {script}: {result:?}"
                    );
                    let expected = if succeeds {
                        format!("/workspace/{}\n", target.trim_start_matches("/workspace/"))
                    } else {
                        String::new()
                    };
                    assert_eq!(result.stdout, expected, "{length} -> {target}: {script}");
                    if succeeds || command.starts_with("readlink") {
                        assert_eq!(result.stderr, "", "{script}");
                    }
                    assert!(!result.used_typescript_bridge);
                }
            }
        }
    }
}

#[test]
fn physical_canonicalization_detects_cycles_but_allows_revisiting_finished_links() {
    let mut shell = shell_with_chain(65, "h0");
    let setup = shell
        .exec("ln -s self self; ln -s grow/tail grow; ln -s dir link")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    for command in [
        "readlink -f",
        "readlink -e",
        "realpath",
        "realpath -P",
        "realpath -e",
    ] {
        for operand in ["h0", "self", "grow"] {
            let result = shell.exec(&format!("{command} {operand}")).unwrap();
            assert_eq!(result.exit_code, 1, "{command} {operand}: {result:?}");
            assert_eq!(result.stdout, "");
            if command.starts_with("realpath") {
                assert!(result.stderr.contains("ELOOP:"), "{result:?}");
            }
        }
    }
    for command in ["readlink -m", "realpath -m"] {
        let result = shell
            .exec(&format!("{command} h0/tail self grow h0/../link"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (
                0,
                "/workspace/h0/tail\n/workspace/self\n/workspace/grow/tail\n/workspace/dir\n",
                ""
            )
        );
    }
    for command in [
        "readlink -f",
        "readlink -e",
        "readlink -m",
        "realpath -P",
        "realpath -e",
        "realpath -m",
    ] {
        let result = shell
            .exec(&format!("{command} link/../link/../link"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "/workspace/dir\n", ""),
            "{command}"
        );
    }
}

#[test]
fn canonicalization_preserves_work_memory_and_filesystem_limits() {
    for command in [
        "readlink -vf",
        "readlink -ve",
        "readlink -vm",
        "realpath -P",
        "realpath -e",
        "realpath -m",
    ] {
        for (limits, expected) in [
            (
                ShellLimits {
                    max_loop_iterations: 32,
                    ..Default::default()
                },
                "maxLoopIterations",
            ),
            (
                ShellLimits {
                    max_filesystem_operations: 32,
                    ..Default::default()
                },
                "maxFileSystemOperations",
            ),
            (
                ShellLimits {
                    max_memory_bytes: 2048,
                    ..Default::default()
                },
                "Memory budget exceeded",
            ),
        ] {
            let mut shell = shell_with_chain(65, "file");
            shell.set_limits(limits);
            let result = shell.exec(&format!("{command} h0"));
            let error = match result {
                Ok(output) => {
                    assert_ne!(output.exit_code, 0, "{command}: {output:?}");
                    assert!(output.stdout.is_empty(), "{command}: {output:?}");
                    output.stderr
                }
                Err(error) => error,
            };
            assert!(
                error.contains(expected),
                "{command}: {error:?}, expected {expected}"
            );
        }
    }
    // Command-local canonicalization must not raise the general resolver limit.
    let mut shell = shell_with_chain(65, "file");
    let result = shell.exec("cat h0").unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(result.stderr.contains("ELOOP:"), "{result:?}");
}

#[test]
fn logical_and_no_symlink_modes_keep_their_existing_resolution_rules() {
    let mut shell = shell_with_chain(41, "file");
    for command in ["realpath -L", "realpath -Lm"] {
        let result = shell.exec(&format!("{command} h0")).unwrap();
        assert_eq!(result.exit_code, 1, "{command}: {result:?}");
        assert!(result.stderr.contains("ELOOP:"), "{result:?}");
    }
    let result = shell.exec("realpath -sm h0").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "/workspace/h0\n", "")
    );
}
