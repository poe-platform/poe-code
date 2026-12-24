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
fn shuffle_matches_recorded_csv_cases() {
    // xan 0.62.0-rc.2, release commit 402b12355c991033e2bc275ac08564e4f57b8963.
    let mut shell = shell(Arc::new(MemoryVfs::new().fuse()));
    for (args, input, expected) in [
        ("", "n\n1\n", "n\n1\n"),
        ("", "n;x\n1;2\n", "n;x\n1;2\n"),
        ("", "n\n", "n\n"),
        ("", "", ""),
        ("-n", "1\n", "1\n"),
        (
            "-d ';'",
            "name;value\r\n\"a;b\";2\r\n",
            "name,value\na;b,2\n",
        ),
        (
            "--delimiter=';'",
            "name;value\n\"a\nb\";\"c\"\"d\"\n",
            "name,value\n\"a\nb\",\"c\"\"d\"\n",
        ),
        ("", "n\n\n\"\"\n", "n\n\"\"\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!("xan shuffle {args}"),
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
}

#[test]
fn shuffle_help_describes_the_bounded_native_profile() {
    let mut shell = shell(Arc::new(MemoryVfs::new().fuse()));
    let result = shell.exec("xan shuffle --help").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(result.stdout.contains("--no-headers"));
    assert!(
        result
            .stdout
            .contains("--seed and --external are unsupported")
    );
    assert!(!result.used_typescript_bridge);
    assert!(shell.exec("xan --help").unwrap().stdout.contains("shuffle"));
}

#[test]
fn shuffle_preserves_headers_and_every_row_including_duplicates() {
    let mut shell = shell(Arc::new(MemoryVfs::new().fuse()));
    for args in ["", "--no-headers"] {
        let input = if args.is_empty() {
            "n\n1\n2\n2\n3\n4\n"
        } else {
            "1\n2\n2\n3\n4\n"
        };
        let result = shell
            .exec_with_options(
                &format!("xan shuffle {args}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        let mut rows = result.stdout.lines();
        if args.is_empty() {
            assert_eq!(rows.next(), Some("n"));
        }
        let mut rows: Vec<_> = rows.collect();
        rows.sort_unstable();
        assert_eq!(rows, ["1", "2", "2", "3", "4"]);
    }
}

#[test]
fn shuffle_rejects_invalid_input_without_mutating_output() {
    let mut shell = shell(Arc::new(MemoryVfs::new().fuse()));
    assert_eq!(shell.exec("printf KEEP >out").unwrap().exit_code, 0);
    for args in [
        "--unknown",
        "--seed 42",
        "--external",
        "-d xx",
        "-d",
        "-o",
        "--no-headers=true",
        "- -",
        "missing.csv",
    ] {
        let result = shell
            .exec_with_options(
                &format!("xan shuffle -o out {args}"),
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
    for input in ["a,b\n1,2\n3\n", "a,b\n1,2,3\n"] {
        let result = shell
            .exec_with_options(
                "xan shuffle -o out",
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stderr.contains("fields"), "{result:?}");
        assert_eq!(shell.exec("cat out").unwrap().stdout, "KEEP");
    }
}

#[test]
fn shuffle_uses_virtual_files_and_propagates_output_errors() {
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
        assert_eq!(shell.exec("printf 'n\\n1\\n' >input.csv; printf KEEP >out; chmod 640 out; mkdir folder; ln input.csv alias").unwrap().exit_code, 0);
        for output in ["-o out", "--output=out", "-oout"] {
            let result = shell.exec(&format!("xan shuffle {output} alias")).unwrap();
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
                shell.exec("cat out; stat -c %a out").unwrap().stdout,
                "n\n1\n640\n"
            );
        }
        let result = shell.exec("xan shuffle --output - -- input.csv").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "n\n1\n");
        assert_eq!(shell.exec("test ! -e ./-").unwrap().exit_code, 0);
        for target in ["folder", "missing/out", "input.csv/child"] {
            let result = shell
                .exec(&format!("xan shuffle input.csv -o {target}"))
                .unwrap();
            assert_ne!(result.exit_code, 0, "{result:?}");
            assert!(result.stderr.contains(target), "{result:?}");
        }
        let result = shell.exec("xan shuffle input.csv -o input.csv").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(
            shell.exec("cat input.csv alias").unwrap().stdout,
            "n\n1\nn\n1\n"
        );
        assert_eq!(
            shell
                .exec("printf 'a,b\\n1,2\\n' | xan shuffle -o result.tsv; cat result.tsv")
                .unwrap()
                .stdout,
            "a\tb\n1\t2\n"
        );
    }
}

#[test]
fn shuffle_infers_file_delimiters_and_honors_explicit_overrides() {
    let mut shell = shell(Arc::new(MemoryVfs::new().fuse()));
    for (path, delimiter) in [
        ("input.tsv", "\t"),
        ("input.tab", "\t"),
        ("input.ssv", ";"),
        ("input.scsv", ";"),
        ("input.psv", "|"),
    ] {
        assert_eq!(
            shell
                .exec(&format!(
                    "printf 'a{delimiter}b\\n1{delimiter}2\\n' >{path}"
                ))
                .unwrap()
                .exit_code,
            0
        );
        let result = shell.exec(&format!("xan shuffle {path}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "a,b\n1,2\n", ""),
            "{result:?}"
        );
    }
    assert_eq!(
        shell
            .exec("printf 'a,b\\n1,2\\n' >input.tsv")
            .unwrap()
            .exit_code,
        0
    );
    assert_eq!(
        shell.exec("xan shuffle -d, input.tsv").unwrap().stdout,
        "a,b\n1,2\n"
    );
}

#[test]
fn shuffle_obeys_execution_limits() {
    let mut shell = shell(Arc::new(MemoryVfs::new().fuse()));
    assert_eq!(shell.exec("printf KEEP >out").unwrap().exit_code, 0);
    for limits in [
        ShellLimits {
            max_input_bytes: 4,
            ..Default::default()
        },
        ShellLimits {
            max_output_bytes: 4,
            ..Default::default()
        },
        ShellLimits {
            max_loop_iterations: 2,
            ..Default::default()
        },
        ShellLimits {
            max_memory_bytes: 64,
            ..Default::default()
        },
    ] {
        shell.set_limits(limits);
        let result = shell.exec_with_options(
            "xan shuffle -o out",
            ExecOptions {
                stdin: Some("n\n1\n2\n3\n4\n".into()),
                ..Default::default()
            },
        );
        shell.set_limits(ShellLimits::default());
        assert!(
            result.is_err() || result.as_ref().is_ok_and(|r| r.exit_code != 0),
            "{result:?}"
        );
        assert_eq!(shell.exec("cat out").unwrap().stdout, "KEEP");
    }
}
