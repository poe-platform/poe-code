use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn native_node_buffer_from_conversions() {
    for source in [
        include_bytes!("../../safe-bash-command-node/src/fixtures/buffer-from-views.cjs")
            .as_slice(),
        include_bytes!("../../safe-bash-command-node/src/fixtures/buffer-from-arraylike.cjs")
            .as_slice(),
        include_bytes!("../../safe-bash-command-node/src/fixtures/buffer-from-coercion.cjs")
            .as_slice(),
    ] {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/views.cjs",
            source,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell.exec("node /views.cjs").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, "ok\n");
        assert!(result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
    }
}
