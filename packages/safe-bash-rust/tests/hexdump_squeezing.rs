use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::run_fuse_future;
use safe_bash_rust::{
    BackendMode, FuseMount, MemoryVfs, MountFuse, OverlayFuse, Shell, ShellOptions,
};
use std::sync::Arc;

#[test]
fn hexdump_squeezes_only_complete_identical_rows() {
    let full = "  61 61 61 61 61 61 61 61  61 61 61 61 61 61 61 61  |aaaaaaaaaaaaaaaa|\n";
    let partial = "  61                                                |a|\n";
    let custom = "hexdump -e '4/1 \"%02x \" \"\\n\"'";
    let byte_hex_full = "  61".repeat(16);
    let byte_hex_partial = format!("  61{}", " ".repeat(60));
    let byte_hex_sample = format!(
        "0000000  61  62  63  64  65  66  67  68{}\n0000008\n",
        " ".repeat(32)
    );
    let cases = [
        ("hexdump -X", "abcdefgh".into(), byte_hex_sample.clone()),
        ("hexdump -vX", "abcdefgh".into(), byte_hex_sample.clone()),
        (
            "hexdump -e '\"%07_ax\" 16/1 \" %3.2x\" \"\\n\"' -e '\"%07_Ax\\n\"'",
            "abcdefgh".into(),
            byte_hex_sample,
        ),
        (
            "hexdump -X",
            "a".repeat(33),
            format!("0000000{byte_hex_full}\n*\n0000020{byte_hex_partial}\n0000021\n"),
        ),
        (
            "hexdump -vX",
            "a".repeat(33),
            format!("0000000{byte_hex_full}\n0000010{byte_hex_full}\n0000020{byte_hex_partial}\n0000021\n"),
        ),
        (
            "hexdump -Xv",
            "a".repeat(32),
            format!("0000000{byte_hex_full}\n0000010{byte_hex_full}\n0000020\n"),
        ),
        (
            "hexdump -X -s1 -n2",
            "abcdefgh".into(),
            format!("0000001  62  63{}\n0000003\n", " ".repeat(56)),
        ),
        (
            "hexdump -X",
            "\\000\\177\\200\\377a".into(),
            format!("0000000  00  7f  80  ff  61{}\n0000005\n", " ".repeat(44)),
        ),
        ("hexdump -X", String::new(), String::new()),
        ("hexdump -X -n0", "abcdefgh".into(), String::new()),
        (
            "hexdump -C",
            "a".repeat(17),
            format!("00000000{full}00000010{partial}00000011\n"),
        ),
        (
            "hexdump -C",
            "a".repeat(33),
            format!("00000000{full}*\n00000020{partial}00000021\n"),
        ),
        (
            "hexdump -C",
            "a".repeat(48),
            format!("00000000{full}*\n00000030\n"),
        ),
        (
            "hexdump -v -C",
            "a".repeat(33),
            format!("00000000{full}00000010{full}00000020{partial}00000021\n"),
        ),
        (
            "hexdump -C -n 17",
            "a".repeat(32),
            format!("00000000{full}00000010{partial}00000011\n"),
        ),
        (
            "hexdump -C -s 1",
            "a".repeat(18),
            format!("00000001{full}00000011{partial}00000012\n"),
        ),
        (
            "hexdump -C",
            format!("{}b", "a".repeat(16)),
            format!(
                "00000000{full}00000010  62                                                |b|\n00000011\n"
            ),
        ),
        (
            "hexdump -C",
            "a".into(),
            format!("00000000{partial}00000001\n"),
        ),
        (
            "hd",
            "a".repeat(17),
            format!("00000000{full}00000010{partial}00000011\n"),
        ),
        (custom, "a".repeat(5), "61 61 61 61\n61         \n".into()),
        (
            custom,
            "a".repeat(9),
            "61 61 61 61\n*\n61         \n".into(),
        ),
        (custom, "a".repeat(12), "61 61 61 61\n*\n".into()),
        // Padding makes the last buffer byte-for-byte identical to a full zero
        // row, but it must still be printed because only one byte was consumed.
        (
            "hexdump -e '4/1 \"%02x \" \"\\n\"'",
            "\\000".repeat(5),
            "00 00 00 00\n00         \n".into(),
        ),
    ];
    for profile in ["memory", "mount", "overlay"] {
        for (command, input, expected) in &cases {
            let memory = Arc::new(MemoryVfs::new().fuse());
            let fs: Arc<dyn FuseFileSystem> = match profile {
                "memory" => memory,
                "mount" => Arc::new(
                    MountFuse::new(vec![
                        FuseMount {
                            path: "/".into(),
                            core: Arc::new(MemoryVfs::new().fuse()),
                            read_only: false,
                        },
                        FuseMount {
                            path: "/work".into(),
                            core: memory,
                            read_only: false,
                        },
                    ])
                    .unwrap(),
                ),
                "overlay" => {
                    Arc::new(OverlayFuse::new(memory, Arc::new(MemoryVfs::new().fuse())).unwrap())
                }
                _ => unreachable!(),
            };
            let mut shell = Shell::new(
                fs.clone(),
                ShellOptions {
                    cwd: Some("/".into()),
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let setup = shell
                .exec(&format!(
                    "mkdir -p /work; cd /work; printf '{input}' >input; chmod 640 input; ln input alias"
                ))
                .unwrap();
            assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
            let before = shell.exec("stat -c '%i:%a:%h:%s' input alias").unwrap();
            assert_eq!(before.exit_code, 0, "{before:?}");
            for invocation in [
                format!("{command} input"),
                format!("printf '{input}' | {command}"),
                format!("{command} <alias"),
            ] {
                let result = shell.exec(&invocation).unwrap();
                assert_eq!(
                    (
                        result.exit_code,
                        result.stdout.as_str(),
                        result.stderr.as_str()
                    ),
                    (0, expected.as_str(), ""),
                    "{profile}: {invocation}"
                );
                assert!(!result.used_typescript_bridge);
            }
            let after = shell.exec("stat -c '%i:%a:%h:%s' input alias").unwrap();
            assert_eq!(after.exit_code, 0, "{after:?}");
            assert_eq!(after.stdout, before.stdout);
            let unchanged = shell
                .exec(&format!(
                    "printf '{input}' | cmp - input && cmp input alias"
                ))
                .unwrap();
            assert_eq!(
                (unchanged.exit_code, unchanged.stderr.as_str()),
                (0, ""),
                "{profile}: {unchanged:?}"
            );
            drop(shell);
            run_fuse_future(fs.destroy()).unwrap();
        }
    }
}
