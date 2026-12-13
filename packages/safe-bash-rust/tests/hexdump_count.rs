use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::run_fuse_future;
use safe_bash_rust::{
    BackendMode, FuseMount, MemoryVfs, MountFuse, OverlayFuse, Shell, ShellOptions,
};
use std::sync::Arc;

#[test]
fn hexdump_count_bases_and_suffixes() {
    let input = "abcdefgh".repeat(256);
    let cases = [
        ("0x4", 4),
        ("0X10", 16),
        ("010", 8),
        ("1b", 512),
        ("1k", 1024),
        ("1m", 2048),
        ("4", 4),
        ("16", 16),
        ("0", 0),
    ];
    for profile in ["memory", "mount", "overlay"] {
        for (count, length) in cases {
            let command = format!("hexdump -v -C -n {count}");
            let mut expected = String::new();
            for (row, bytes) in input.as_bytes()[..length].chunks(16).enumerate() {
                expected.push_str(&format!("{:08x}  ", row * 16));
                for column in 0..16 {
                    if column == 8 {
                        expected.push(' ');
                    }
                    if let Some(byte) = bytes.get(column) {
                        expected.push_str(&format!("{byte:02x} "));
                    } else {
                        expected.push_str("   ");
                    }
                }
                expected.push_str(&format!(" |{}|\n", std::str::from_utf8(bytes).unwrap()));
            }
            if length > 0 {
                expected.push_str(&format!("{length:08x}\n"));
            }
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
