use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn binary_counts_split_nul_and_lf_records() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded Safe Bash 1.0.1109 results; no host-command fallback.
    for (input, flags, pattern, stdout, status) in [
        ("a\0hit\0b\0hit\0", "", "hit", "2\n", 0),
        ("hit\0hit\n", "", "hit", "2\n", 0),
        ("hit\nhit\n", "", "hit", "2\n", 0),
        ("a\0hit\0b\0hit\0", "-a", "hit", "1\n", 0),
        ("hit\0hit\n", "-a", "hit", "1\n", 0),
        ("hit\0hit\n", "", "absent", "0\n", 1),
        ("hit\0hit\n", "-I", "hit", "0\n", 1),
        ("hit\0hit\n", "-m1", "hit", "1\n", 0),
        ("hit\0hit\n", "-z", "hit", "2\n", 0),
        ("hit\0hit\n", "-zo", "hit", "2\n", 0),
    ] {
        for mode in ["", "-F", "-E"] {
            let script = format!("grep {mode} -c {flags} {pattern}");
            let result = shell
                .exec_with_options(
                    &script,
                    ExecOptions {
                        stdin: Some(input.into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (status, stdout, ""),
                "{script}: {input:?}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn aliases_count_binary_file_segments() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/a",
        b"a\0hit\0b\0hit\0",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for command in ["egrep", "fgrep", "rgrep"] {
        let result = shell.exec(&format!("{command} -c hit /a")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "2\n", ""),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
