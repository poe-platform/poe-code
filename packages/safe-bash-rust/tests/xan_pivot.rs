use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn pivot_recorded_upstream_result() {
    // xan 0.62.0-rc.2, release commit 402b12355c991033e2bc275ac08564e4f57b8963.
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec_with_options(
            "xan pivot",
            ExecOptions {
                stdin: Some("dept,name,value\nx,Jan,1\nx,Feb,2\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "dept,Jan,Feb\nx,1,2\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn pivot_options_and_aggregates() {
    // Bounded profile cases; upstream's pivot_missing and pivot_multiple_selection
    // establish encounter order, empty cells, and joining pivot names.
    for (command, input, expected) in [
        (
            "xan pivot-wider",
            "value,dept,name\n1,x,Jan\n2,y,Feb\n3,x,Feb\n",
            "dept,Jan,Feb\nx,1,3\ny,,2\n",
        ),
        (
            "xan pivot year 'sum(population)' -g country",
            "country,city,year,population\nUS,A,2020,3\nUS,B,2020,5\nNL,C,2010,2\n",
            "country,2020,2010\nUS,8,\nNL,,2\n",
        ),
        (
            "xan pivot country,year 'first(population)' --column-sep /",
            "country,city,year,population\nUS,A,2020,3\nNL,B,2010,2\n",
            "city,US/2020,NL/2010\nA,3,\nB,,2\n",
        ),
        (
            "xan pivot -n 1 'first(col(2))'",
            "x,Jan,1\nx,Feb,2\n",
            "x,1,2\n",
        ),
        (
            "xan pivot -d';' name 'last(value)' -",
            "dept;name;value\nx;Jan;1\nx;Jan;2\n",
            "dept,Jan\nx,2\n",
        ),
        (
            "xan pivot name 'count()' -g dept",
            "dept,name,value\nx,Jan,1\nx,Jan,\n",
            "dept,Jan\nx,2\n",
        ),
        (
            "xan pivot name 'count(value)'",
            "dept,name,value\nx,Jan,1\nx,Jan,\n",
            "dept,Jan\nx,1\n",
        ),
        (
            "xan pivot name 'sum(value)'",
            "dept,name,value\nx,Jan,9007199254740993\nx,Jan,2\n",
            "dept,Jan\nx,9007199254740995\n",
        ),
        (
            "xan pivot name 'mean(value)'",
            "dept,name,value\nx,Jan,1\nx,Jan,2\n",
            "dept,Jan\nx,1.5\n",
        ),
        (
            "xan pivot name 'min(value)'",
            "dept,name,value\nx,Jan,3\nx,Jan,2\n",
            "dept,Jan\nx,2\n",
        ),
        (
            "xan pivot name 'max(value)'",
            "dept,name,value\nx,Jan,3\nx,Jan,2\n",
            "dept,Jan\nx,3\n",
        ),
        (
            "xan pivot name 'max(value)'",
            "dept,name,value\nx,Jan,9007199254740992\nx,Jan,9007199254740993\n",
            "dept,Jan\nx,9007199254740993\n",
        ),
        ("xan pivot", "dept,name,value\n", "dept\n"),
        (
            "xan pivot",
            "dept,name,value\n\"x,y\",\"a,b\",\"line\nvalue\"\n",
            "dept,\"a,b\"\n\"x,y\",\"line\nvalue\"\n",
        ),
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
fn pivot_rejects_invalid_input_without_replacing_output() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("printf KEEP > result.csv").unwrap().exit_code, 0);
    for (args, input) in [
        ("", "dept,month,value\nx,Jan,1\n"),
        ("", "dept,name,value\nx,Jan\n"),
        ("name 'sum(value)'", "dept,name,value\nx,Jan,word\n"),
        ("name 'sum(value)'", "dept,name,value\nx,Jan,1e309\n"),
        ("missing 'first(value)'", "dept,name,value\n"),
        ("name 'first(missing)'", "dept,name,value\n"),
        ("name 'first(name)'", "dept,name,value\n"),
        ("name 'first(value)' -g name", "dept,name,value\n"),
        ("name 'first(value)' -g value", "dept,name,value\n"),
        ("name 'first(value)' -g missing", "dept,name,value\n"),
        ("name 'unknown(value)'", "dept,name,value\n"),
        ("name 'first(value) garbage'", "dept,name,value\n"),
        ("name 'first(value)' a b", "dept,name,value\n"),
        ("--wat", "dept,name,value\n"),
        ("--delimiter=ab", "dept,name,value\n"),
        ("--groupby", "dept,name,value\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!("xan pivot -o result.csv {args}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{args}: {result:?}");
        assert!(result.stderr.starts_with("xan pivot:"), "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("cat result.csv").unwrap().stdout, "KEEP");
    }
}

#[test]
fn pivot_obeys_work_memory_and_output_budgets() {
    use safe_bash_rust::ShellLimits;
    for (limits, error) in [
        (
            ShellLimits {
                max_input_bytes: 8,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_loop_iterations: 3,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
        (
            ShellLimits {
                max_output_bytes: 8,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_memory_bytes: 2048,
                ..Default::default()
            },
            "Memory",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for output in ["", " -o result.csv"] {
            shell.set_limits(limits.clone());
            let result = shell.exec_with_options(
                &format!("xan pivot{output}"),
                ExecOptions {
                    stdin: Some(format!("dept,name,value\nx,Jan,{}\n", "1".repeat(100))),
                    ..Default::default()
                },
            );
            match result {
                Ok(result) => {
                    assert_ne!(result.exit_code, 0, "{error}: {result:?}");
                    assert!(result.stderr.contains(error), "{result:?}");
                    assert!(!result.used_typescript_bridge);
                }
                Err(message) => assert!(message.contains(error), "{message}"),
            }
            shell.set_limits(ShellLimits::default());
            assert_eq!(shell.exec("test ! -e result.csv").unwrap().exit_code, 0);
        }
    }
}

#[test]
fn pivot_output_uses_supplied_vfs() {
    use safe_bash_rust::vfs::{
        fuse::FuseFileSystem,
        mount::{FuseMount, MountFuse},
        overlay::OverlayFuse,
    };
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
        let mut shell = Shell::new(
            fs,
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(shell.exec("mkdir work && cd work && printf 'dept,name,value\\nx,Jan,1\\nx,Feb,2\\n' > ./-data.csv && printf KEEP > existing && chmod 640 existing && mkdir folder").unwrap().exit_code, 0);
        for option in ["-o", "--output"] {
            for (target, error) in [
                ("missing/result", "ENOENT"),
                ("folder", "EISDIR"),
                ("existing/child", "ENOTDIR"),
            ] {
                let result = shell
                    .exec(&format!("xan pivot ./-data.csv {option} {target}"))
                    .unwrap();
                assert_ne!(result.exit_code, 0, "{result:?}");
                assert!(result.stderr.contains(error), "{result:?}");
                assert_eq!(result.stdout, "");
                assert!(!result.used_typescript_bridge);
            }
        }
        for option in ["--output=existing", "-oexisting"] {
            let result = shell
                .exec(&format!("xan pivot {option} -- -data.csv"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                shell.exec("cat existing").unwrap().stdout,
                "dept,Jan,Feb\nx,1,2\n"
            );
        }
        assert_eq!(shell.exec("stat -c %a existing").unwrap().stdout, "640\n");
        let result = shell.exec("xan pivot ./-data.csv -o result.tsv").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(
            shell.exec("cat result.tsv").unwrap().stdout,
            "dept\tJan\tFeb\nx\t1\t2\n"
        );
        assert_eq!(
            shell.exec("xan pivot ./-data.csv -o -").unwrap().stdout,
            "dept,Jan,Feb\nx,1,2\n"
        );
        assert_eq!(
            shell.exec("cat ./-data.csv").unwrap().stdout,
            "dept,name,value\nx,Jan,1\nx,Feb,2\n"
        );
        assert_ne!(
            shell
                .exec("xan pivot missing.csv -o existing")
                .unwrap()
                .exit_code,
            0
        );
        assert_eq!(
            shell.exec("cat existing").unwrap().stdout,
            "dept,Jan,Feb\nx,1,2\n"
        );
    }
}

#[test]
fn pivot_respects_read_only_mounts_and_cannot_read_host_files() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
    let root = Arc::new(MemoryVfs::new().fuse());
    let options = ShellOptions {
        cwd: Some("/".into()),
        mode: BackendMode::NativeOnly,
        ..Default::default()
    };
    let mut shell = Shell::new(root.clone(), options.clone());
    assert_eq!(
        shell
            .exec("printf 'dept,name,value\\nx,Jan,1\\n' > input.csv && printf KEEP > output.csv")
            .unwrap()
            .exit_code,
        0
    );
    let mount = MountFuse::new(vec![FuseMount {
        path: "/".into(),
        core: root,
        read_only: true,
    }])
    .unwrap();
    let mut shell = Shell::new(Arc::new(mount), options);
    let result = shell.exec("xan pivot input.csv -o output.csv").unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(result.stderr.contains("EROFS"), "{result:?}");
    assert!(!result.used_typescript_bridge);
    assert_eq!(shell.exec("cat output.csv").unwrap().stdout, "KEEP");
    let result = shell.exec("xan pivot /etc/hostname").unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "");
    assert!(!result.used_typescript_bridge);
}
