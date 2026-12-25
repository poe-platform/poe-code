use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn grep_max_count_accepts_negative_one_as_unlimited() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    for (path, bytes) in [
        (b"/a".as_slice(), b"none\nhit\n".as_slice()),
        (b"/multiple".as_slice(), b"hit\nnone\nhit\nhit\n".as_slice()),
    ] {
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU grep results; all files and execution stay in memory.
    for (script, code, stdout) in [
        ("grep -m-1 hit /a", 0, "hit\n"),
        ("grep -m -1 hit /a", 0, "hit\n"),
        ("grep --max-count=-1 hit /multiple", 0, "hit\nhit\nhit\n"),
        ("grep --max-count -1 hit /multiple", 0, "hit\nhit\nhit\n"),
        ("grep -m-1 hit /multiple", 0, "hit\nhit\nhit\n"),
        ("grep -cm -1 hit /multiple", 0, "3\n"),
        ("grep -m0 hit /missing", 1, ""),
        ("grep -m 1 hit /multiple", 0, "hit\n"),
        ("grep -m2 hit /multiple", 0, "hit\nhit\n"),
        ("grep -m1 -m-1 hit /multiple", 0, "hit\nhit\nhit\n"),
        ("grep -m-1 -m1 hit /multiple", 0, "hit\n"),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.exit_code, code, "{script}: {result:?}");
        assert_eq!(result.stdout.as_bytes(), stdout.as_bytes(), "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert!(!result.used_typescript_bridge, "{script}");
    }
}

#[test]
fn grep_max_count_rejects_malformed_counts() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for value in ["nope", "-1x", "--1", "1.5"] {
        for option in [format!("-m{value}"), format!("-m {value}")] {
            let script = format!("grep {option} hit");
            let result = shell.exec(&script).unwrap();
            assert_eq!(result.exit_code, 2, "{script}: {result:?}");
            assert_eq!(result.stdout, "", "{script}");
            assert!(
                result.stderr.contains("invalid number"),
                "{script}: {result:?}"
            );
            assert!(!result.used_typescript_bridge, "{script}");
        }
    }
}
