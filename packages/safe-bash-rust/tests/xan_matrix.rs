use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn matrix_recorded_native_result() {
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
            "xan matrix count a b",
            ExecOptions {
                stdin: Some("a,b\nx,y\nx,z\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, ",x\ny,1\nz,1\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn matrix_modes_and_options() {
    // Weighted count and adjacency expectations from test_matrix.rs at the same release commit.
    for (command, input, expected) in [
        (
            "count a b -w weight",
            "a,b,weight\none,deux,1\none,trois,5\ntwo,un,2\none,deux,7\n",
            ",one,two\ndeux,8,\ntrois,5,\nun,,2\n",
        ),
        (
            "adj a b -w weight",
            "a,b,weight\none,deux,1\none,trois,5\ntwo,un,2\none,deux,7\none,one,4\ntwo,two,1\ntwo,one,5\n",
            ",one,deux,trois,two,un\none,4,,,5,\ndeux,8,,,,\ntrois,5,,,,\ntwo,,,,1,\nun,,,,2,\n",
        ),
        (
            "adj a b -w weight -U",
            "a,b,weight\none,deux,1\none,trois,5\ntwo,un,2\none,deux,7\none,one,4\ntwo,two,1\ntwo,one,5\n",
            ",deux,one,trois,two,un\ndeux,,8,,,\none,8,4,5,5,\ntrois,,5,,,\ntwo,,5,,1,2\nun,,,,2,\n",
        ),
        (
            "adj a b -U",
            "a,b\nz,a\na,z\nb,a\nz,z\n",
            ",a,z,b\na,,2,1\nz,2,1,\nb,1,,\n",
        ),
        ("count 0 1 -n -d ';' -", "x;y\nx;z\n", ",x\ny,1\nz,1\n"),
        (
            "count a b --weight=w",
            "a,b,w\nx,y,0.5\nx,y,-0.5\nx,z,2\n",
            ",x\ny,0\nz,2\n",
        ),
        (
            "count a b",
            "a,b\n\"Zoë,東京\",\"y\"\"z\"\n",
            ",\"Zoë,東京\"\n\"y\"\"z\",1\n",
        ),
        ("count a b", "a,b\n", "\"\"\n"),
        (
            "corr -s a,b",
            "name,a,b\nx,1,2\ny,2,4\nz,3,6\n",
            ",a,b\na,,1\nb,1,\n",
        ),
        (
            "corr -D",
            "a,b\n1,3\n2,2\n3,1\n",
            ",a,b\na,1.0,-1\nb,-1,1.0\n",
        ),
        ("corr", "a,b\n", ",a,b\na,,\nb,,\n"),
        ("corr -D", "a,b\n", ",a,b\na,1.0,1.0\nb,1.0,1.0\n"),
        ("corr", "a,b\n1,1\n1,1\n", ",a,b\na,,1\nb,1,\n"),
        ("corr", "a,b\n1,2\n1,2\n", ",a,b\na,,NaN\nb,NaN,\n"),
        ("corr -n", "1,2\n2,4\n3,6\n", ",1,2\n1,,1\n2,1,\n"),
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
                &format!("xan matrix {command}"),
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
fn matrix_invalid_inputs_preserve_output() {
    for (command, input) in [
        ("", "a,b\nx,y\n"),
        ("bivar a b", "a,b\n1,2\n"),
        ("count a", "a,b\nx,y\n"),
        ("count a b extra extra", "a,b\nx,y\n"),
        ("count missing b", "a,b\nx,y\n"),
        ("count a,missing b", "a,b\nx,y\n"),
        ("count a:missing b", "a,b\nx,y\n"),
        ("count a,b b", "a,b\nx,y\n"),
        ("count a b -U", "a,b\nx,y\n"),
        ("count a b --wat", "a,b\nx,y\n"),
        ("count a b -d ab", "a,b\nx,y\n"),
        ("count a b --weight", "a,b\nx,y\n"),
        ("count a b --no-headers=true", "a,b\nx,y\n"),
        ("count a b -d , -d ,", "a,b\nx,y\n"),
        ("count a b", "a,b\nx\n"),
        ("count a b", "a,b\nx,y,z\n"),
        ("count a b -w w", "a,b,w\nx,y,wat\n"),
        ("count a b -w w", "a,b,w\nx,y,NaN\n"),
        ("count a b -w w", "a,b,w\nx,y,1e308\nx,y,1e308\n"),
        ("corr -s a", "a,b\n1,2\n"),
        ("corr -s a,missing", "a,b\n1,2\n"),
        ("corr", "a,b\n1,\n"),
        ("corr", "a,b\n1,NaN\n"),
        ("count a b missing.csv", "a,b\nx,y\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.exec("printf KEEP > result.csv").unwrap();
        let result = shell
            .exec_with_options(
                &format!("xan matrix -o result.csv {command}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{command}: {result:?}");
        assert!(result.stderr.starts_with("xan matrix:"), "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("cat result.csv").unwrap().stdout, "KEEP");
    }
}

#[test]
fn matrix_resource_limits_leave_output_intact() {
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
        (
            ShellLimits {
                max_loop_iterations: 3,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
    ] {
        for command in ["count a b", "adj a b", "corr"] {
            let fs = Arc::new(MemoryVfs::new().fuse());
            let options = ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            };
            let mut observer = Shell::new(fs.clone(), options.clone());
            observer.exec("printf KEEP > result.csv").unwrap();
            let mut shell = Shell::new(fs, options);
            shell.set_limits(limits.clone());
            let result = shell.exec_with_options(
                &format!("xan matrix {command} -o result.csv"),
                ExecOptions {
                    stdin: Some("a,b\n1,2\n3,4\n5,6\n".into()),
                    ..Default::default()
                },
            );
            let error = match result {
                Ok(result) => {
                    assert_ne!(result.exit_code, 0, "{command}, {expected}: {result:?}");
                    assert!(!result.used_typescript_bridge);
                    result.stderr
                }
                Err(error) => error,
            };
            assert!(error.contains(expected), "{command}: {error}");
            assert_eq!(observer.exec("cat result.csv").unwrap().stdout, "KEEP");
        }
    }
}

#[test]
fn matrix_virtual_file_output() {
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
        let options = ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        };
        let mut shell = Shell::new(fs.clone(), options.clone());
        assert_eq!(shell.exec("printf 'a,b\nx,y\nx,z\n' > data.csv && printf KEEP > result.csv && chmod 640 result.csv && mkdir folder").unwrap().exit_code, 0);
        for (path, expected) in [
            ("result.csv", ",x\ny,1\nz,1\n"),
            ("result.tsv", "\tx\ny\t1\nz\t1\n"),
            ("-", ",x\ny,1\nz,1\n"),
        ] {
            let result = shell
                .exec(&format!("xan matrix count a b data.csv --output={path}"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
            if path == "-" {
                assert_eq!(result.stdout, expected);
            } else {
                assert_eq!(result.stdout, "");
                assert_eq!(shell.exec(&format!("cat {path}")).unwrap().stdout, expected);
            }
        }
        for (target, error) in [
            ("missing/out", "ENOENT"),
            ("folder", "EISDIR"),
            ("result.csv/child", "ENOTDIR"),
        ] {
            let result = shell
                .exec(&format!("xan matrix count a b data.csv -o {target}"))
                .unwrap();
            assert_ne!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "");
            assert!(result.stderr.contains(error), "{result:?}");
            assert!(!result.used_typescript_bridge);
        }
        assert_eq!(
            shell
                .exec("stat -c %a result.csv && cat data.csv")
                .unwrap()
                .stdout,
            "640\na,b\nx,y\nx,z\n"
        );
        let read_only = Arc::new(
            MountFuse::new(vec![FuseMount {
                path: "/".into(),
                core: fs,
                read_only: true,
            }])
            .unwrap(),
        );
        let result = Shell::new(read_only, options)
            .exec("xan matrix count a b data.csv -o result.csv")
            .unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stderr.contains("EROFS"), "{result:?}");
        assert_eq!(
            shell.exec("cat result.csv").unwrap().stdout,
            ",x\ny,1\nz,1\n"
        );
    }
}
