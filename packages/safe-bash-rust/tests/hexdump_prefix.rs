use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn hexdump_accepts_unique_long_option_prefixes() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for length in ["l", "le", "len", "leng", "lengt", "length"] {
        for args in [format!("--{length}=3"), format!("--{length} 3")] {
            let result = shell
                .exec(&format!("printf ABCDEFGH | hexdump -C {args}"))
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (
                    0,
                    "00000000  41 42 43                                          |ABC|\n00000003\n",
                    ""
                ),
                "{args}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
    for (command, expected) in [
        (
            "hexdump --can --len=2",
            "00000000  41 42                                             |AB|\n00000002\n",
        ),
        (
            "hd --sk=1 --len=2",
            "00000001  42 43                                             |BC|\n00000003\n",
        ),
    ] {
        let result = shell.exec(&format!("printf ABC | {command}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn hexdump_rejects_invalid_long_option_prefixes() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for args in [
        "--len",
        "--len=",
        "--len=-1",
        "--lengthen=2",
        "--one",
        "--two",
        "--for=x",
        "--can=yes",
        "--=2",
    ] {
        let result = shell.exec(&format!("printf ABC | hexdump {args}")).unwrap();
        assert_eq!(result.exit_code, 1, "{args}: {result:?}");
        assert!(result.stdout.is_empty(), "{args}: {result:?}");
        assert!(!result.stderr.is_empty(), "{args}: {result:?}");
        assert!(!result.used_typescript_bridge);
    }
}
