use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::{
    FuseMkdirPathOptions, mkdir_fuse_path, read_fuse_directory, read_fuse_file, run_fuse_future,
    write_fuse_file,
};
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::{Arc, Barrier};

fn shell(fs: Arc<dyn FuseFileSystem>) -> Shell {
    Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/work".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn shared_database_preserves_every_successful_insert() {
    for profile in ["memory", "mount", "overlay"] {
        for concurrent in [false, true] {
            for rounds in [1, 8] {
                let base = Arc::new(MemoryVfs::new().fuse());
                run_fuse_future(mkdir_fuse_path(
                    base.as_ref(),
                    b"/work",
                    &FuseMkdirPathOptions {
                        recursive: true,
                        ..Default::default()
                    },
                ))
                .unwrap();
                let setup = shell(base.clone())
                    .exec("sqlite3 records.sqlite 'CREATE TABLE events(id INTEGER PRIMARY KEY);'")
                    .unwrap();
                assert_eq!(setup.exit_code, 0, "{setup:?}");
                let initial = run_fuse_future(read_fuse_file(
                    base.as_ref(),
                    b"/work/records.sqlite",
                    &Default::default(),
                ))
                .unwrap();
                let fs: Arc<dyn FuseFileSystem> = match profile {
                    "memory" => base.clone(),
                    "overlay" => Arc::new(
                        OverlayFuse::new(base.clone(), Arc::new(MemoryVfs::new().fuse())).unwrap(),
                    ),
                    "mount" => {
                        let child = Arc::new(MemoryVfs::new().fuse());
                        run_fuse_future(write_fuse_file(
                            child.as_ref(),
                            b"/records.sqlite",
                            &initial,
                            &Default::default(),
                        ))
                        .unwrap();
                        Arc::new(
                            MountFuse::new(vec![
                                FuseMount {
                                    path: "/".into(),
                                    core: base.clone(),
                                    read_only: false,
                                },
                                FuseMount {
                                    path: "/work".into(),
                                    core: child,
                                    read_only: false,
                                },
                            ])
                            .unwrap(),
                        )
                    }
                    _ => unreachable!(),
                };
                let namespace =
                    read_fuse_directory(fs.as_ref(), b"/work", &Default::default()).unwrap();
                let barrier = Barrier::new(2);
                let insert = |client: usize| {
                    let mut sh = shell(fs.clone());
                    let mut outcomes = Vec::new();
                    for round in 0..rounds {
                        if concurrent {
                            barrier.wait();
                        }
                        let id = client * 10000 + round + 1;
                        let close = match round % 3 {
                            1 => ".open :memory:",
                            2 => ".exit 0",
                            _ => "",
                        };
                        let result = sh
                            .exec(&format!(
                                "sqlite3 records.sqlite <<'SQL'\nINSERT INTO events VALUES({id});\n{close}\nSQL"
                            ))
                            .unwrap();
                        outcomes.push((id, result));
                    }
                    outcomes
                };
                let outcomes = if concurrent {
                    std::thread::scope(|scope| {
                        let first = scope.spawn(|| insert(0));
                        let second = scope.spawn(|| insert(1));
                        let mut ids = first.join().unwrap();
                        ids.extend(second.join().unwrap());
                        ids
                    })
                } else {
                    let mut ids = insert(0);
                    ids.extend(insert(1));
                    ids
                };
                let mut successful = Vec::new();
                for (id, result) in outcomes {
                    assert!(!result.used_typescript_bridge, "{result:?}");
                    assert_eq!(result.stdout, "", "{result:?}");
                    if result.exit_code == 0 {
                        assert_eq!(result.stderr, "", "{result:?}");
                        successful.push(id);
                    } else {
                        assert!(
                            concurrent && result.stderr.contains("database is locked"),
                            "{profile}: {result:?}"
                        );
                    }
                }
                assert!(!successful.is_empty());
                successful.sort_unstable();
                let expected: String = successful.iter().map(|id| format!("{id}\n")).collect();
                let query = shell(fs.clone())
                    .exec("sqlite3 -readonly records.sqlite 'SELECT id FROM events ORDER BY id;'")
                    .unwrap();
                assert_eq!(query.exit_code, 0, "{query:?}");
                assert_eq!(query.stderr, "");
                assert!(!query.used_typescript_bridge);
                assert_eq!(
                    query.stdout, expected,
                    "{profile}, concurrent={concurrent}, rounds={rounds}"
                );
                assert_eq!(
                    read_fuse_directory(fs.as_ref(), b"/work", &Default::default()).unwrap(),
                    namespace
                );
                if profile == "overlay" {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            base.as_ref(),
                            b"/work/records.sqlite",
                            &Default::default()
                        ))
                        .unwrap(),
                        initial
                    );
                }
                run_fuse_future(fs.destroy()).unwrap();
            }
        }
    }
}

#[test]
fn failed_database_io_budget_preserves_saved_bytes() {
    for input_limit in [true, false] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(mkdir_fuse_path(fs.as_ref(), b"/work", &Default::default())).unwrap();
        let mut sh = shell(fs.clone());
        let setup = sh
            .exec("sqlite3 records.sqlite 'CREATE TABLE events(id); INSERT INTO events VALUES(1);'")
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let before = run_fuse_future(read_fuse_file(
            fs.as_ref(),
            b"/work/records.sqlite",
            &Default::default(),
        ))
        .unwrap();
        let mut limits = safe_bash_rust::ShellLimits::default();
        let expected = if input_limit {
            limits.max_input_bytes = 32;
            "maxInputBytes"
        } else {
            limits.max_output_bytes = 32;
            "maxOutputBytes"
        };
        sh.set_limits(limits);
        let error = match sh.exec("sqlite3 records.sqlite 'INSERT INTO events VALUES(2);'") {
            Ok(result) => {
                assert_ne!(result.exit_code, 0);
                result.stderr
            }
            Err(error) => error,
        };
        assert!(error.contains(expected), "{error}");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                fs.as_ref(),
                b"/work/records.sqlite",
                &Default::default()
            ))
            .unwrap(),
            before
        );
        let recovered = shell(fs.clone())
            .exec("sqlite3 records.sqlite 'INSERT INTO events VALUES(3); SELECT id FROM events ORDER BY id;'")
            .unwrap();
        assert_eq!(recovered.exit_code, 0, "{recovered:?}");
        assert_eq!(recovered.stdout, "1\n3\n");
        run_fuse_future(fs.destroy()).unwrap();
    }
}
