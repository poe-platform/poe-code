use safe_bash_rust::vfs::{
    fuse::FuseFileSystem,
    mount::{FuseMount, MountFuse},
    overlay::OverlayFuse,
};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn slice_routes_every_mode_to_output_files_or_stdout() {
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
    for (profile, fs) in filesystems.into_iter().enumerate() {
        let mut shell = Shell::new(
            fs,
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for (input, mode, expected) in [
            (
                "name,score\nAda,8\nBo,3\n",
                "--len 1",
                "name,score\nAda,8\n",
            ),
            (
                "name,score\nZoë,8\n東京,3\n",
                "--len 1",
                "name,score\nZoë,8\n",
            ),
            ("name,score\n", "--len 1", "name,score\n"),
            ("", "--len 1", ""),
            ("", "--byte-offset 0", ""),
            (
                "name,score\nAda,8\nBo,3\n",
                "--last 1",
                "name,score\nBo,3\n",
            ),
            (
                "name,score\nAda,8\nBo,3\n",
                "--index 1",
                "name,score\nBo,3\n",
            ),
            (
                "name,score\nAda,8\nBo,3\n",
                "--indices 1,0,1",
                "name,score\nAda,8\nBo,3\n",
            ),
            (
                "name,score\nAda,8\nBo,3\n",
                "--byte-offset 11 --end-byte 17",
                "name,score\nAda,8\n",
            ),
            (
                "name,score\nAda,8\nBo,3\n",
                "--byte-offset 11 --end-byte 16 --raw",
                "name,score\nAda,8\n",
            ),
            (
                "name,score\nAda,8\nBo,3\n",
                "--start-condition 'score < 8'",
                "name,score\nBo,3\n",
            ),
            ("Ada,8\nBo,3\n", "--no-headers --len 1", "Ada,8\n"),
        ] {
            let setup = shell
                .exec(&format!(
                    "printf '%s' '{input}' >data.csv && ln data.csv source-link"
                ))
                .unwrap();
            assert_eq!(setup.exit_code, 0, "{setup:?}");
            for output_option in [
                "-o output",
                "--output output",
                "--output=output",
                "-ooutput",
            ] {
                for before in [true, false] {
                    for existing in [false, true] {
                        if existing {
                            let setup = shell
                                .exec("printf 'OLD longer contents' >output && chmod 640 output")
                                .unwrap();
                            assert_eq!(setup.exit_code, 0, "{setup:?}");
                        }
                        let args = if before {
                            format!("{output_option} {mode} data.csv")
                        } else {
                            format!("{mode} data.csv {output_option}")
                        };
                        let result = shell.exec(&format!("xan slice {args}")).unwrap();
                        assert_eq!(result.exit_code, 0, "profile {profile}, {args}: {result:?}");
                        assert_eq!(result.stdout, "", "profile {profile}, {args}: {result:?}");
                        assert_eq!(result.stderr, "");
                        assert!(!result.used_typescript_bridge);
                        let content = shell.exec("cat output").unwrap();
                        assert_eq!(content.exit_code, 0, "{content:?}");
                        assert_eq!(content.stdout, expected, "profile {profile}, {args}");
                        if existing {
                            assert_eq!(shell.exec("stat -c %a output").unwrap().stdout, "640\n");
                        }
                        assert_eq!(shell.exec("rm output").unwrap().exit_code, 0);
                    }
                }
            }
            for output_option in ["", "-o -", "--output -"] {
                let result = shell
                    .exec(&format!("xan slice {output_option} {mode} data.csv"))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
                assert_eq!(result.stdout, expected, "{mode}, {output_option}");
                assert_eq!(result.stderr, "");
                assert!(!result.used_typescript_bridge);
            }
            let preserved = shell
                .exec("cat data.csv source-link && stat -c %h data.csv && test ! -e ./-")
                .unwrap();
            assert_eq!(preserved.exit_code, 0, "{preserved:?}");
            assert_eq!(preserved.stdout, format!("{input}{input}2\n"));
            assert_eq!(shell.exec("rm data.csv source-link").unwrap().exit_code, 0);
        }
    }
}

#[test]
fn slice_reports_output_write_errors() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("printf 'name\nAda\n' >data.csv && mkdir folder && printf KEEP >plain")
            .unwrap()
            .exit_code,
        0
    );
    for target in ["missing/output", "folder", "plain/child"] {
        let result = shell
            .exec(&format!("xan slice --len 1 data.csv -o {target}"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{target}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains(target), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
    assert_eq!(
        shell.exec("cat data.csv plain").unwrap().stdout,
        "name\nAda\nKEEP"
    );
}
