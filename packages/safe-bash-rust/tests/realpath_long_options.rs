use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/workspace".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec(
            "mkdir -p /workspace/d/nested; touch d/file; ln -s d link; ln -s d/nested nested-link",
        )
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    assert!(setup.stderr.is_empty(), "{setup:?}");
    shell
}

#[test]
fn realpath_accepts_unique_long_prefixes_and_full_names() {
    let mut shell = shell();
    // Recorded GNU coreutils behavior; fixtures and execution stay in MemoryVfs.
    for (full, shortest, args, stdout) in [
        ("--relative-to", "--relative-t", "=d d/file", "file\n"),
        ("--relative-base", "--relative-b", "=d d/file", "file\n"),
        (
            "--canonicalize-missing",
            "--canonicalize-m",
            " absent/child",
            "/workspace/absent/child\n",
        ),
        (
            "--canonicalize-existing",
            "--canonicalize-e",
            " d/file",
            "/workspace/d/file\n",
        ),
        (
            "--canonicalize",
            "--canonicalize",
            " d/file",
            "/workspace/d/file\n",
        ),
        ("--strip", "--s", " link/file", "/workspace/link/file\n"),
        (
            "--no-symlinks",
            "--n",
            " link/file",
            "/workspace/link/file\n",
        ),
        ("--physical", "--p", " nested-link/..", "/workspace/d\n"),
        ("--logical", "--l", " nested-link/..", "/workspace\n"),
        ("--quiet", "--q", " d/file", "/workspace/d/file\n"),
        ("--zero", "--z", " d/file", "/workspace/d/file\0"),
    ] {
        for length in shortest.len()..=full.len() {
            let command = format!("realpath {}{args}", &full[..length]);
            let result = shell.exec(&command).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, stdout, ""),
                "{command}"
            );
            assert!(!result.used_typescript_bridge, "{command}");
        }
    }
}

#[test]
fn realpath_prefixes_preserve_values_order_and_terminator() {
    let mut shell = shell();
    for (args, stdout) in [
        ("--relative-t d d/file", "file\n"),
        ("d/file --relative-b d", "file\n"),
        ("--relative-t=d --relative-b=d d/file", "file\n"),
        ("--relative-t=d --relative-t=. d/file", "d/file\n"),
        ("--relative-t=d=file d/file", "../d/file\n"),
        ("--relative-t -- d/file", "../d/file\n"),
        (
            "--canonicalize-e --canonicalize-m absent/child",
            "/workspace/absent/child\n",
        ),
        (
            "--canonicalize-m --canonicalize d/missing",
            "/workspace/d/missing\n",
        ),
        ("--s --p link/file", "/workspace/d/file\n"),
        ("--p --s link/file", "/workspace/link/file\n"),
        (
            "-- --relative-t=d --canonicalize-m -",
            "/workspace/--relative-t=d\n/workspace/--canonicalize-m\n/workspace/-\n",
        ),
    ] {
        let result = shell.exec(&format!("realpath {args}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, stdout, ""),
            "{args}"
        );
        assert!(!result.used_typescript_bridge, "{args}");
    }
    let result = shell
        .exec("realpath --canonicalize-m --canonicalize-e --q absent/child")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (1, "", "")
    );
}

#[test]
fn realpath_rejects_ambiguous_unknown_and_malformed_long_options() {
    let mut shell = shell();
    for (args, diagnostic) in [
        ("--c d/file", "is ambiguous"),
        ("--canonicalize- d/file", "is ambiguous"),
        ("--relative=d d/file", "is ambiguous"),
        ("--relative- d d/file", "is ambiguous"),
        ("--unknown d/file", "unrecognized option"),
        ("--relative-tos=d d/file", "unrecognized option"),
        ("--q=x d/file", "doesn't allow an argument"),
        ("--canonicalize-m= d/file", "doesn't allow an argument"),
        ("--canonicalize=x d/file", "doesn't allow an argument"),
        ("--relative-t", "requires an argument"),
        ("--relative-base", "requires an argument"),
    ] {
        let result = shell.exec(&format!("realpath {args}")).unwrap();
        assert_eq!(result.exit_code, 1, "{args}: {result:?}");
        assert_eq!(result.stdout, "", "{args}");
        assert!(result.stderr.contains(diagnostic), "{args}: {result:?}");
        assert!(!result.used_typescript_bridge, "{args}");
    }
}

#[test]
fn realpath_information_prefixes_match_full_names() {
    let mut shell = shell();
    for full in ["--help", "--version"] {
        let expected = shell.exec(&format!("realpath {full}")).unwrap();
        for length in 3..full.len() {
            let prefix = &full[..length];
            let result = shell.exec(&format!("realpath {prefix}")).unwrap();
            assert_eq!(result.exit_code, 0, "{prefix}: {result:?}");
            assert_eq!(result.stdout, expected.stdout, "{prefix}");
            assert_eq!(result.stderr, "", "{prefix}");
            assert!(!result.used_typescript_bridge, "{prefix}");
        }
    }
}
