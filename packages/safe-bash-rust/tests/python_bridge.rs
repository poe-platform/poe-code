use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn failed_python_does_not_replay_prior_shell_writes() {
    let fs = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &fs.fuse(),
        b"/work",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/work".into()),
            mode: BackendMode::Hybrid,
            ..Default::default()
        },
    );
    shell
        .exec("printf once >> visits; python3 -c 'raise SystemExit(7)'")
        .unwrap();
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/work/visits",
            &Default::default()
        ))
        .unwrap(),
        b"once"
    );
}

#[test]
#[ignore = "requires SAFE_BASH_PYODIDE_MODULE_URL pointing to installed Pyodide 314.0.6"]
fn configured_pyodide_shares_virtual_files_and_is_discoverable() {
    assert!(
        !std::env::var("SAFE_BASH_PYODIDE_MODULE_URL")
            .unwrap()
            .is_empty()
    );
    let fs = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &fs.fuse(),
        b"/work",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/work/input.txt";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"hello",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/work".into()),
            mode: BackendMode::Hybrid,
            ..Default::default()
        },
    );
    assert_eq!(
        shell.exec("command -v python python3").unwrap().exit_code,
        0
    );
    let result = shell.exec("python3 -c 'import sys; assert sys.platform == \"emscripten\"; open(\"output.txt\",\"w\").write(open(\"input.txt\").read().upper())'").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(result.used_typescript_bridge);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/work/output.txt",
            &Default::default()
        ))
        .unwrap(),
        b"HELLO"
    );
    assert_eq!(
        shell
            .exec("/usr/bin/python -c 'raise SystemExit(7)'")
            .unwrap()
            .exit_code,
        7
    );
}
