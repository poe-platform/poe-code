use safe_bash_rust::vfs::{
    fuse::FuseFileSystem,
    mount::{FuseMount, MountFuse},
    overlay::OverlayFuse,
};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell(fs: Arc<dyn FuseFileSystem>) -> Shell {
    Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn sample_matches_recorded_case_and_csv_boundaries() {
    // First case recorded from xan 0.62.0-rc.2 release commit
    // 402b12355c991033e2bc275ac08564e4f57b8963; no reference executable in CI.
    let mut shell = shell(Arc::new(MemoryVfs::new().fuse()));
    for (args, input, expected) in [
        ("5", "n\n1\n2\n", "n\n1\n2\n"),
        ("5", "n\n", "n\n"),
        ("18446744073709551615", "n\n1\n", "n\n1\n"),
        ("5", "n\n\u{feff}Zoë\n東京\n", "n\n\u{feff}Zoë\n東京\n"),
        ("5", "", ""),
        ("5 -n", "1\n2\n", "1\n2\n"),
        (
            "5 -d ';'",
            "name;value\r\n\"a;b\";2\r\n",
            "name,value\na;b,2\n",
        ),
        ("5", "n\n\n\"\"\n\"a\nb\"\n", "n\n\"\"\n\"a\nb\"\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!("xan sample {args}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{args}: {result:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
    let result = shell.exec("xan sample --help").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(result.stdout.contains("sample-size"));
    assert!(shell.exec("xan --help").unwrap().stdout.contains("sample"));
}

#[test]
fn sample_selects_unique_population_rows() {
    let mut shell = shell(Arc::new(MemoryVfs::new().fuse()));
    let result = shell
        .exec_with_options(
            "xan sample 3",
            ExecOptions {
                stdin: Some("n\n1\n2\n3\n4\n5\n6\n7\n8\n9\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    let mut lines = result.stdout.lines();
    assert_eq!(lines.next(), Some("n"));
    let rows: Vec<_> = lines.collect();
    assert_eq!(rows.len(), 3);
    assert!(
        rows.iter()
            .all(|s| (1..=9).contains(&s.parse::<u8>().unwrap()))
    );
    assert_eq!(
        rows.iter().collect::<std::collections::BTreeSet<_>>().len(),
        3
    );
}

#[test]
fn sample_validates_before_mutating_output() {
    let mut shell = shell(Arc::new(MemoryVfs::new().fuse()));
    assert_eq!(shell.exec("printf KEEP >out").unwrap().exit_code, 0);
    for args in [
        "",
        "0",
        "-1",
        "1.5",
        "abc",
        "18446744073709551616",
        "1 --seed 42",
        "1 -d xx",
        "1 --output",
        "1 missing.csv",
        "1 - -",
        "1 --bogus",
    ] {
        let result = shell
            .exec_with_options(
                &format!("xan sample -o out {args}"),
                ExecOptions {
                    stdin: Some("n\n1\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("cat out").unwrap().stdout, "KEEP");
    }
    let result = shell
        .exec_with_options(
            "xan sample 1 -o out",
            ExecOptions {
                stdin: Some("a,b\n1,2\n3\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert_eq!(shell.exec("cat out").unwrap().stdout, "KEEP");
}

#[test]
fn sample_uses_vfs_for_input_and_output() {
    let filesystems: [Arc<dyn FuseFileSystem>; 3] = [
        Arc::new(MemoryVfs::new().fuse()),
        Arc::new(
            MountFuse::new(vec![FuseMount {
                path: "/".into(),
                core: Arc::new(MemoryVfs::new().fuse()),
                read_only: false,
            }])
            .unwrap(),
        ),
        Arc::new(
            OverlayFuse::new(
                Arc::new(MemoryVfs::new().fuse()),
                Arc::new(MemoryVfs::new().fuse()),
            )
            .unwrap(),
        ),
    ];
    for fs in filesystems {
        let mut shell = shell(fs);
        assert_eq!(shell.exec("printf 'n\\n1\\n2\\n' >input.csv && printf KEEP >out && chmod 640 out && mkdir folder && ln input.csv alias").unwrap().exit_code, 0);
        for output in ["-o out", "--output=out", "-oout"] {
            let result = shell.exec(&format!("xan sample {output} 5 alias")).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "", ""),
                "{result:?}"
            );
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                shell.exec("cat out && stat -c %a out").unwrap().stdout,
                "n\n1\n2\n640\n"
            );
        }
        let result = shell.exec("xan sample 5 --output - -- input.csv").unwrap();
        assert_eq!(result.stdout, "n\n1\n2\n");
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(shell.exec("test ! -e ./-").unwrap().exit_code, 0);
        for target in ["folder", "missing/out", "input.csv/child"] {
            let result = shell
                .exec(&format!("xan sample 5 input.csv -o {target}"))
                .unwrap();
            assert_ne!(result.exit_code, 0, "{result:?}");
            assert!(result.stderr.contains(target), "{result:?}");
        }
        assert_eq!(
            shell.exec("cat input.csv alias").unwrap().stdout,
            "n\n1\n2\nn\n1\n2\n"
        );
    }
}

#[test]
fn sample_obeys_execution_limits() {
    let mut shell = shell(Arc::new(MemoryVfs::new().fuse()));
    for (limits, expected) in [
        (
            ShellLimits {
                max_input_bytes: 4,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 4,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_loop_iterations: 2,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
        (
            ShellLimits {
                max_memory_bytes: 64,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
    ] {
        shell.set_limits(limits);
        let result = shell.exec_with_options(
            "xan sample 5",
            ExecOptions {
                stdin: Some("n\n1\n2\n3\n4\n".into()),
                ..Default::default()
            },
        );
        let error = match result {
            Err(error) => error,
            Ok(result) => {
                assert_ne!(result.exit_code, 0, "{result:?}");
                result.stderr
            }
        };
        assert!(error.contains(expected), "expected {expected}: {error}");
    }
}

#[test]
fn sample_preserves_output_on_limits_and_read_only_mounts() {
    let memory = Arc::new(MemoryVfs::new().fuse());
    let mut writable = shell(memory.clone());
    assert_eq!(writable.exec("printf KEEP >out").unwrap().exit_code, 0);
    writable.set_limits(ShellLimits {
        max_output_bytes: 3,
        ..Default::default()
    });
    let result = writable.exec_with_options(
        "xan sample 5 -o out",
        ExecOptions {
            stdin: Some("n\n1\n2\n".into()),
            ..Default::default()
        },
    );
    assert!(result.is_err() || result.as_ref().is_ok_and(|r| r.exit_code != 0));
    writable.set_limits(ShellLimits::default());
    assert_eq!(writable.exec("cat out").unwrap().stdout, "KEEP");
    let mut readonly = shell(Arc::new(
        MountFuse::new(vec![FuseMount {
            path: "/".into(),
            core: memory,
            read_only: true,
        }])
        .unwrap(),
    ));
    let result = readonly
        .exec_with_options(
            "xan sample 5 -o out",
            ExecOptions {
                stdin: Some("n\n1\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(!result.used_typescript_bridge);
    assert!(result.stderr.contains("EROFS"), "{result:?}");
    assert_eq!(readonly.exec("cat out").unwrap().stdout, "KEEP");
}

#[test]
fn sample_cancels_and_releases_memory_admissions() {
    use safe_bash_rust::{ExecutionBudget, commands::structured::try_run_structured_command};
    let fs = MemoryVfs::new().fuse();
    for (input, cancelled, code) in [
        ("n\n1\n2\n", false, 0),
        ("a,b\n1\n", false, 1),
        ("n\n1\n", true, 1),
    ] {
        let budget = ExecutionBudget::default();
        if cancelled {
            budget.cancel_token.cancel();
        }
        let result = try_run_structured_command(
            "xan",
            &["sample".into(), "5".into()],
            input,
            "/",
            &Default::default(),
            &fs,
            &budget,
        )
        .unwrap();
        assert_eq!(result.exit_code, code, "{result:?}");
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        if cancelled {
            assert!(result.stderr.contains("cancelled"), "{result:?}");
        }
    }
}
