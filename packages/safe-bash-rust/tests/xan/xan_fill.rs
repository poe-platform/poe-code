use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn xan_fill_recorded_native_result() {
    // Recorded xan 0.62.0-rc.2, release commit 402b12355c991033e2bc275ac08564e4f57b8963.
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec_with_options(
            "xan fill",
            ExecOptions {
                stdin: Some("a,b\n1,\n,2\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "a,b\n1,\n1,2\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn xan_fill_options_and_empty_cells() {
    for (command, input, expected) in [
        (
            "xan fill",
            "a,b\n,\n1,\n,2\n,\n3,\n",
            "a,b\n,\n1,\n1,2\n1,2\n3,2\n",
        ),
        ("xan fill -s a", "a,b\n1,2\n,\n", "a,b\n1,2\n1,\n"),
        (
            "xan fill --select=a --value=0",
            "a,b\n,\n1,2\n,\n",
            "a,b\n0,\n1,2\n0,\n",
        ),
        ("xan fill -v0", "a,b\n,\n", "a,b\n0,0\n"),
        ("xan fill -v ''", "a,b\n1,2\n,\n", "a,b\n1,2\n,\n"),
        ("xan fill -n -s0", "1,2\n,\n", "1,2\n1,\n"),
        (
            "xan fill -s a:b",
            "a,b,c\n1,2,3\n,,\n",
            "a,b,c\n1,2,3\n1,2,\n",
        ),
        ("xan fill -d ';' -", "a;b\n1;2\n;\n", "a,b\n1,2\n1,2\n"),
        (
            "xan fill",
            "a,b\n\"Zoë,東京\",2\n,\n",
            "a,b\n\"Zoë,東京\",2\n\"Zoë,東京\",2\n",
        ),
        ("xan fill", "a,b\n1,2\n ,\n", "a,b\n1,2\n ,2\n"),
        ("xan fill", "a\n\"\"\n1\n\"\"\n", "a\n\"\"\n1\n1\n"),
        ("xan fill", "a,b\n", "a,b\n"),
        ("xan fill", "", ""),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                command,
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, expected, "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn xan_fill_rejects_invalid_input_without_replacing_output() {
    for command in [
        "xan fill --wat",
        "xan fill -v",
        "xan fill -s missing",
        "xan fill -s a,missing",
        "xan fill -s a:missing",
        "xan fill -d ab",
        "xan fill one two",
        "xan fill missing.csv",
        "xan fill -v 0 -v 1",
        "xan fill -s ''",
        "xan fill --no-headers=true",
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                command,
                ExecOptions {
                    stdin: Some("a,b\n1,2\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{command}: {result:?}");
        assert!(result.stderr.starts_with("xan fill:"), "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
    }
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("printf KEEP > result.csv").unwrap().exit_code, 0);
    let result = shell
        .exec_with_options(
            "xan fill -o result.csv",
            ExecOptions {
                stdin: Some("a,b\n1,2\n3\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(result.stderr.contains("inconsistent field count"));
    assert_eq!(shell.exec("cat result.csv").unwrap().stdout, "KEEP");
}

#[test]
fn xan_fill_enforces_limits_before_output_writes() {
    for (limits, expected) in [
        (
            ShellLimits {
                max_output_bytes: 12,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_loop_iterations: 1,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
        (
            ShellLimits {
                max_memory_bytes: 1024,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
        (
            ShellLimits {
                max_input_bytes: 8,
                ..Default::default()
            },
            "maxInputBytes",
        ),
    ] {
        for output in ["", " -o result.csv"] {
            let fs = Arc::new(MemoryVfs::new().fuse());
            let options = ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            };
            let mut shell = Shell::new(fs.clone(), options.clone());
            shell.set_limits(limits.clone());
            let result = shell.exec_with_options(
                &format!("xan fill -v replacement{output}"),
                ExecOptions {
                    stdin: Some("a,b\n1,2\n,\n".into()),
                    ..Default::default()
                },
            );
            let error = match result {
                Ok(result) => {
                    assert_ne!(result.exit_code, 0, "{result:?}");
                    assert!(!result.used_typescript_bridge);
                    result.stderr
                }
                Err(error) => error,
            };
            assert!(error.contains(expected), "{error}");
            assert_eq!(
                Shell::new(fs, options)
                    .exec("test ! -e result.csv")
                    .unwrap()
                    .exit_code,
                0
            );
        }
    }
}

#[test]
fn xan_fill_respects_read_only_mounts_and_output_formats() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
    let root = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        root.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("printf 'a,b\\n1,2\\n,\\n' > input.csv && printf KEEP > output.csv")
            .unwrap()
            .exit_code,
        0
    );
    for (path, expected) in [
        ("output.tsv", "a\tb\n1\t2\n1\t2\n"),
        ("-", "a,b\n1,2\n1,2\n"),
    ] {
        let result = shell
            .exec(&format!("xan fill input.csv -o {path}"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(!result.used_typescript_bridge);
        let output = if path == "-" {
            result.stdout
        } else {
            shell.exec(&format!("cat {path}")).unwrap().stdout
        };
        assert_eq!(output, expected);
    }
    let mounted = Arc::new(
        MountFuse::new(vec![FuseMount {
            path: "/".into(),
            core: root,
            read_only: true,
        }])
        .unwrap(),
    );
    let mut shell = Shell::new(
        mounted,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("xan fill input.csv -o output.csv").unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(result.stderr.contains("EROFS"), "{result:?}");
    assert!(!result.used_typescript_bridge);
    assert_eq!(shell.exec("cat output.csv").unwrap().stdout, "KEEP");
    let result = shell.exec("xan fill /etc/hostname").unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "");
}
