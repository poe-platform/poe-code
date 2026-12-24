use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn protected_error_matches_recorded_pandoc_output_without_a_bridge() {
    let fs = Arc::new(MemoryVfs::new());
    let source=b"local function audit() local ok,msg=pcall(function()error('audit',0)end); return tostring(ok)..':'..msg end\nfunction Str(el) return pandoc.Str(tostring(audit())) end";
    for (path, bytes) in [
        (b"/input.md".as_slice(), b"input\n".as_slice()),
        (b"/filter.lua".as_slice(), source.as_slice()),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("pandoc -f markdown -t plain --lua-filter filter.lua input.md")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "false:audit\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}
