use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn du_exclusions_match_filename_bytes_in_the_c_locale() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("mkdir sample").unwrap().exit_code, 0);
    let names = ["𐀀", "x", "5", "[]", "*", "@(x|5)", "a-b", "é"];
    for name in names {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            format!("/sample/{name}").as_bytes(),
            b"x",
            &Default::default(),
        ))
        .unwrap();
    }
    let before = fs.export_entries().unwrap();
    // Recorded GNU coreutils 9.4, LC_ALL=C, with explicit operands in this order.
    let cases: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/du-exclude-bytes.json")).unwrap();
    let operands = names.map(|name| format!("'sample/{name}'")).join(" ");
    for case in cases.as_array().unwrap() {
        let pattern = case["pattern"].as_str().unwrap();
        let command = format!("LC_ALL=C du -b --exclude='{pattern}' {operands}");
        let result = shell.exec(&command).unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert!(result.stderr.is_empty(), "{command}: {result:?}");
        assert_eq!(result.stdout, case["stdout"].as_str().unwrap(), "{command}");
    }
    assert_eq!(fs.export_entries().unwrap(), before);
}

#[test]
fn du_orders_children_by_filename_bytes() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("mkdir order; printf x > order/𐀀; printf x > order/\u{e000}; du -abc order")
        .unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.exit_code, 0);
    assert!(result.stderr.is_empty());
    assert_eq!(
        result.stdout,
        "1\torder/\u{e000}\n1\torder/𐀀\n2\torder\n2\ttotal\n"
    );
}

#[test]
fn du_accepts_backslashes_in_posix_directory_entries() {
    let (mut shell, fs) = Shell::with_memory_fs();
    assert_eq!(shell.exec("mkdir names").unwrap().exit_code, 0);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/names/z\\x",
        b"x",
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("du -ab names").unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.exit_code, 0);
    assert!(result.stderr.is_empty());
    assert_eq!(result.stdout, "1\tnames/z\\x\n1\tnames\n");
}
