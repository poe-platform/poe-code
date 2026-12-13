use safe_bash_rust::vfs::{
    fuse::FuseFileSystem,
    mount::{FuseMount, MountFuse},
    overlay::OverlayFuse,
};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shells() -> [Shell; 3] {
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
    filesystems.map(|fs| {
        Shell::new(
            fs,
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        )
    })
}

#[test]
fn split_reports_output_directory_errors() {
    for mut shell in shells() {
        assert_eq!(shell.exec("printf KEEP >plain").unwrap().exit_code, 0);
        for input in ["n,v\na,1\nb,2\n", "n,v\nZoë,1\n東京,2\n", "n,v\n"] {
            assert_eq!(
                shell
                    .exec(&format!("printf '%s' '{input}' >input.csv"))
                    .unwrap()
                    .exit_code,
                0
            );
            for target in ["plain", "plain/child"] {
                let result = shell
                    .exec(&format!("xan split -S 1 -O {target} input.csv"))
                    .unwrap();
                assert_eq!(result.exit_code, 1, "{target}, {input:?}: {result:?}");
                assert_eq!(result.stdout, "");
                assert!(result.stderr.starts_with("xan: "), "{result:?}");
                assert!(result.stderr.contains("output directory"), "{result:?}");
                assert!(result.stderr.contains(target), "{result:?}");
                assert!(!result.used_typescript_bridge);
            }
            assert_eq!(
                shell.exec("cat plain input.csv").unwrap().stdout,
                format!("KEEP{input}")
            );
        }
    }
}

#[test]
fn split_stops_at_the_first_failed_chunk_without_rolling_back_previous_chunks() {
    for mut shell in shells() {
        for blocked in [0, 1] {
            let setup = shell.exec(&format!(
                "printf 'n,v\na,1\nb,2\nc,3\n' >input.csv && ln input.csv source-link && mkdir -p chunks/{blocked}.csv && printf KEEP >chunks/2.csv"
            )).unwrap();
            assert_eq!(setup.exit_code, 0, "{setup:?}");
            let result = shell.exec("xan split -S 1 -O chunks input.csv").unwrap();
            assert_eq!(result.exit_code, 1, "blocked {blocked}: {result:?}");
            assert_eq!(result.stdout, "");
            assert!(result.stderr.starts_with("xan: "), "{result:?}");
            assert!(result.stderr.contains("output file"), "{result:?}");
            assert!(
                result.stderr.contains(&format!("chunks/{blocked}.csv")),
                "{result:?}"
            );
            assert!(result.stderr.contains("EISDIR"), "{result:?}");
            assert!(!result.used_typescript_bridge);
            if blocked == 0 {
                assert_eq!(shell.exec("test ! -e chunks/1.csv").unwrap().exit_code, 0);
            } else {
                assert_eq!(shell.exec("cat chunks/0.csv").unwrap().stdout, "n,v\na,1\n");
            }
            let preserved = shell.exec(&format!(
                "test -d chunks/{blocked}.csv && cat chunks/2.csv input.csv source-link && stat -c %h input.csv"
            )).unwrap();
            assert_eq!(preserved.exit_code, 0, "{preserved:?}");
            assert_eq!(
                preserved.stdout,
                "KEEPn,v\na,1\nb,2\nc,3\nn,v\na,1\nb,2\nc,3\n2\n"
            );
            assert_eq!(
                shell
                    .exec("rm -r chunks input.csv source-link")
                    .unwrap()
                    .exit_code,
                0
            );
        }
    }
}

#[test]
fn split_preserves_chunk_bytes_modes_and_empty_input_behavior() {
    for mut shell in shells() {
        for (mask, mode) in [("022", "644"), ("077", "600")] {
            assert_eq!(shell.exec(&format!("umask {mask}")).unwrap().exit_code, 0);
            for (input, chunks) in [
                ("n,v\na,1\nb,2\n", vec!["n,v\na,1\n", "n,v\nb,2\n"]),
                (
                    "n,v\nZoë,1\n東京,2\n",
                    vec!["n,v\nZoë,1\n", "n,v\n東京,2\n"],
                ),
                ("n,v\n", vec!["n,v\n"]),
                ("", vec![]),
            ] {
                let setup = shell.exec(&format!(
                    "printf '%s' '{input}' >input.csv && ln input.csv source-link && mkdir existing overwrite && printf 'OLD longer contents' >overwrite/0.csv && chmod 640 overwrite/0.csv"
                )).unwrap();
                assert_eq!(setup.exit_code, 0, "{setup:?}");
                for target in ["fresh", "nested/chunks", "existing", "overwrite"] {
                    let result = shell
                        .exec(&format!("xan split -S 1 -O {target} input.csv"))
                        .unwrap();
                    assert_eq!(result.exit_code, 0, "{target}, {input:?}: {result:?}");
                    assert_eq!(result.stdout, "");
                    assert_eq!(result.stderr, "");
                    assert!(!result.used_typescript_bridge);
                    for (index, chunk) in chunks.iter().enumerate() {
                        let output = shell
                            .exec(&format!(
                                "cat {target}/{index}.csv && stat -c %a {target}/{index}.csv"
                            ))
                            .unwrap();
                        assert_eq!(output.exit_code, 0, "{output:?}");
                        let expected_mode = if target == "overwrite" && index == 0 {
                            "640"
                        } else {
                            mode
                        };
                        assert_eq!(output.stdout, format!("{chunk}{expected_mode}\n"));
                    }
                    if chunks.is_empty() && target == "overwrite" {
                        assert_eq!(
                            shell.exec("cat overwrite/0.csv").unwrap().stdout,
                            "OLD longer contents"
                        );
                    } else {
                        assert_eq!(
                            shell
                                .exec(&format!("test ! -e {target}/{}.csv", chunks.len()))
                                .unwrap()
                                .exit_code,
                            0
                        );
                    }
                }
                let preserved = shell
                    .exec("cat input.csv source-link && stat -c %h input.csv")
                    .unwrap();
                assert_eq!(preserved.exit_code, 0, "{preserved:?}");
                assert_eq!(preserved.stdout, format!("{input}{input}2\n"));
                assert_eq!(
                    shell
                        .exec("rm -rf fresh nested existing overwrite input.csv source-link")
                        .unwrap()
                        .exit_code,
                    0
                );
            }
        }
    }
}
