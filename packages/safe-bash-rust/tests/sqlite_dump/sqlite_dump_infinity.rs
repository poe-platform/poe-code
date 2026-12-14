use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn dump_restores_infinite_real_values() {
    let source = include_bytes!("../fixtures/sqlite-dump-recordings/infinity.db");
    let vfs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &vfs.fuse(),
        b"/source.db",
        source,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(vfs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            cwd: Some("/".into()),
            ..ShellOptions::default()
        },
    );
    let dump = shell.exec("sqlite3 /source.db .dump").unwrap();
    assert_eq!(dump.exit_code, 0, "{}", dump.stderr);
    assert_eq!(
        dump.stdout,
        include_str!("../fixtures/sqlite-dump-recordings/infinity.sql")
    );
}
