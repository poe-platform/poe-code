use safe_bash_rust::vfs::fuse::FuseAttributes;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn readlink_only_reports_operand_errors_in_verbose_mode() {
    let fs = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &fs.fuse(),
        b"/locked",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(setattr_fuse_path(
        &fs.fuse(),
        b"/locked",
        &FuseAttributes {
            mode: Some(0),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &fs.fuse(),
        b"loop",
        b"/loop",
        &Default::default(),
    ))
    .unwrap();
    let mut sh = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for path in ["/locked/f", "/loop/f", "/missing"] {
        for flag in ["", "-q", "-v -q"] {
            let result = sh.exec(&format!("readlink {flag} {path}")).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (1, "", ""),
                "{flag} {path}"
            );
        }
        let result = sh.exec(&format!("readlink -v {path}")).unwrap();
        assert_eq!(result.exit_code, 1);
        assert!(
            result.stderr.starts_with("readlink: "),
            "{path}: {result:?}"
        );
    }
}
