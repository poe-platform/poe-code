use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn native_shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn xan_unpivot_output_errors_across_virtual_filesystems() {
    super::xan_output::check_output(
        "unpivot jan,feb -N month -V count",
        &[
            (
                "dept,jan,feb\nx,1,2\n",
                "dept,month,count\nx,jan,1\nx,feb,2\n",
            ),
            ("dept,jan,feb\n", "dept,month,count\n"),
        ],
    );
}

#[test]
fn xan_unpivot_recorded_native_result_and_selection() {
    // First case: recorded xan 0.62.0-rc.2 at 402b12355c991033e2bc275ac08564e4f57b8963.
    // Remaining cases exercise that revision's documented unpivot operation.
    for (command, input, expected) in [
        (
            "xan unpivot jan,feb -N month -V count",
            "dept,jan,feb\nx,1,2\n",
            "dept,month,count\nx,jan,1\nx,feb,2\n",
        ),
        (
            "xan unpivot feb:jan",
            "dept,jan,feb\nx,1,2\ny,3,4\n",
            "dept,name,value\nx,feb,2\nx,jan,1\ny,feb,4\ny,jan,3\n",
        ),
        (
            "xan unpivot jan,jan",
            "dept,jan\nx,1\n",
            "dept,name,value\nx,jan,1\nx,jan,1\n",
        ),
        (
            "xan pivot-longer '*'",
            "jan,feb\n1,2\n",
            "name,value\njan,1\nfeb,2\n",
        ),
        (
            "xan unpivot '!0'",
            "dept,jan,feb\nx,1,2\n",
            "dept,name,value\nx,jan,1\nx,feb,2\n",
        ),
        (
            "xan unpivot -n 1: -N ignored",
            "x,1,2\ny,3,4\n",
            "x,1,1\nx,2,2\ny,1,3\ny,2,4\n",
        ),
        (
            "xan unpivot jan --delimiter=';' --name-column=month --value-column=count -",
            "dept;jan\n東京;\"1,2\"\n",
            "dept,month,count\n東京,jan,\"1,2\"\n",
        ),
        (
            "xan unpivot jan -N 'month,name' -Vcount",
            "dept,jan\n\"x\ny\",\"a\"\"b\"\n",
            "dept,\"month,name\",count\n\"x\ny\",jan,\"a\"\"b\"\n",
        ),
        (
            "xan unpivot jan",
            "dept,jan\nx,\n",
            "dept,name,value\nx,jan,\n",
        ),
        ("xan unpivot jan", "dept,jan\n", "dept,name,value\n"),
    ] {
        let result = native_shell()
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
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn xan_unpivot_invalid_input_preserves_output() {
    let mut shell = native_shell();
    assert_eq!(shell.exec("printf KEEP > result.csv").unwrap().exit_code, 0);
    for (args, input) in [
        ("", "dept,jan\nx,1\n"),
        ("jan,missing", "dept,jan\nx,1\n"),
        ("jan:missing", "dept,jan\nx,1\n"),
        ("100", "dept,jan\nx,1\n"),
        ("-- -9223372036854775808", "dept,jan\nx,1\n"),
        ("jan[-9223372036854775808]", "dept,jan\nx,1\n"),
        ("jan", "dept,jan\nx\n"),
        ("jan", "dept,jan\nx,1,2\n"),
        ("jan --unknown", "dept,jan\nx,1\n"),
        ("jan --delimiter=ab", "dept,jan\nx,1\n"),
        ("jan --name-column", "dept,jan\nx,1\n"),
        ("jan --value-column", "dept,jan\nx,1\n"),
        ("jan a b", "dept,jan\nx,1\n"),
        ("jan missing.csv", "dept,jan\nx,1\n"),
        ("-n jan", "dept,jan\nx,1\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!("xan unpivot -o result.csv {args}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{args}: {result:?}");
        assert!(result.stderr.starts_with("xan unpivot:"), "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("cat result.csv").unwrap().stdout, "KEEP");
    }
}

#[test]
fn xan_unpivot_limits_preserve_output() {
    for (limits, expected) in [
        (
            ShellLimits {
                max_output_bytes: 31,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_loop_iterations: 5,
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
            assert_eq!(shell.exec("printf KEEP > result.csv").unwrap().exit_code, 0);
            shell.set_limits(limits.clone());
            let result = shell.exec_with_options(
                &format!("xan unpivot jan,feb{output}"),
                ExecOptions {
                    stdin: Some("dept,jan,feb\nx,1,2\n".into()),
                    ..Default::default()
                },
            );
            let error = match result {
                Ok(result) => {
                    assert_ne!(result.exit_code, 0, "{expected}, {output}: {result:?}");
                    assert!(!result.used_typescript_bridge);
                    result.stderr
                }
                Err(error) => error,
            };
            assert!(error.contains(expected), "{error}");
            assert_eq!(
                Shell::new(fs, options)
                    .exec("cat result.csv")
                    .unwrap()
                    .stdout,
                "KEEP"
            );
        }
    }
}

#[test]
fn xan_unpivot_vfs_operands_and_output_options() {
    let mut shell = native_shell();
    assert_eq!(
        shell
            .exec("mkdir work && cd work && printf 'dept,jan,feb\nx,1,2\n' > ./-input.csv")
            .unwrap()
            .exit_code,
        0
    );
    for option in ["--output=result.tsv", "-oresult.tsv"] {
        let result = shell
            .exec(&format!("xan unpivot {option} -- jan: -input.csv"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            shell.exec("cat result.tsv").unwrap().stdout,
            "dept\tname\tvalue\nx\tjan\t1\nx\tfeb\t2\n"
        );
    }
    let result = shell.exec("xan unpivot jan: ./-input.csv -o -").unwrap();
    assert_eq!(result.stdout, "dept,name,value\nx,jan,1\nx,feb,2\n");
    assert_eq!(
        shell.exec("cat ./-input.csv").unwrap().stdout,
        "dept,jan,feb\nx,1,2\n"
    );
}

#[test]
fn xan_unpivot_respects_read_only_mounts_and_cannot_read_host_files() {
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
            .exec("printf 'dept,jan\nx,1\n' > input.csv && printf KEEP > output.csv")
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
    let result = shell
        .exec("xan unpivot jan input.csv -o output.csv")
        .unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(result.stderr.contains("EROFS"), "{result:?}");
    assert!(!result.used_typescript_bridge);
    assert_eq!(shell.exec("cat output.csv").unwrap().stdout, "KEEP");
    let result = shell.exec("xan unpivot 0 /etc/hostname").unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "");
    assert!(!result.used_typescript_bridge);
}
