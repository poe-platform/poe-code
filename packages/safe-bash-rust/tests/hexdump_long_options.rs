use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::run_fuse_future;
use safe_bash_rust::{
    BackendMode, FuseMount, MemoryVfs, MountFuse, OverlayFuse, Shell, ShellOptions,
};
use std::sync::Arc;

#[test]
fn hexdump_long_options_preserve_output_and_inputs() {
    let cases = [
        ("--canonical --skip 1 --length 2", "-C -s 1 -n 2"),
        ("--one-byte-octal", "-b"),
        ("--one-byte-char", "-c"),
        ("--one-byte-hex", "-X"),
        ("--one-byte-hex --no-squeezing", "-vX"),
        ("--one-byte-hex --skip=1 --length=2", "-X -s1 -n2"),
        ("--canonical", "-C"),
        ("--two-bytes-decimal", "-d"),
        ("--two-bytes-octal", "-o"),
        ("--two-bytes-hex", "-x"),
        ("--no-squeezing -C", "-vC"),
        ("--length 2", "-n 2"),
        ("--length=2", "-n2"),
        ("--skip 1", "-s 1"),
        ("--skip=1", "-s1"),
        (
            "--format '4/1 \"%02x\" \"\\n\"'",
            "-e '4/1 \"%02x\" \"\\n\"'",
        ),
        (
            "--format='4/1 \"%02x\" \"\\n\"'",
            "-e'4/1 \"%02x\" \"\\n\"'",
        ),
        ("--length=0", "-n0"),
        ("--skip=0x1 --length=2 -C", "-s0x1 -n2 -C"),
        (
            "--format='1/1 \"%02x=\"' --format='1/1 \"%c\\n\"'",
            "-e'1/1 \"%02x=\"' -e'1/1 \"%c\\n\"'",
        ),
    ];
    let input = "abcdefgh".repeat(6);
    for profile in ["memory", "mount", "overlay"] {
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
        let setup = shell.exec(&format!(
            "mkdir -p /work; cd /work; printf '{input}' >input; chmod 640 input; ln input alias; ln input ./--canonical"
        )).unwrap();
        assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
        let before = shell
            .exec("stat -c '%i:%a:%h:%s' input alias ./--canonical")
            .unwrap();
        assert_eq!(before.exit_code, 0, "{before:?}");
        for (long, short) in cases {
            for (prefix, operand) in [
                (String::new(), "input"),
                (format!("printf '{input}' | "), ""),
                (String::new(), "<alias"),
                (String::new(), "-- --canonical"),
            ] {
                let control = shell
                    .exec(&format!("{prefix}hexdump {short} {operand}"))
                    .unwrap();
                assert_eq!(
                    (control.exit_code, control.stderr.as_str()),
                    (0, ""),
                    "{profile}: {short}"
                );
                let invocation = format!("{prefix}hexdump {long} {operand}");
                let result = shell.exec(&invocation).unwrap();
                assert_eq!(
                    (
                        result.exit_code,
                        result.stdout.as_str(),
                        result.stderr.as_str()
                    ),
                    (0, control.stdout.as_str(), ""),
                    "{profile}: {invocation}"
                );
                assert!(!result.used_typescript_bridge);
                assert!(!control.used_typescript_bridge);
            }
        }
        for command in [
            "printf abcdefgh | hexdump --canonical --skip 1 --length 2",
            "hexdump --canonical --skip=1 --length=2 input",
            "hd --skip=1 --length=2 input",
        ] {
            let result = shell.exec(command).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (
                    0,
                    "00000001  62 63                                             |bc|\n00000003\n",
                    ""
                ),
                "{profile}: {command}"
            );
        }
        let after = shell
            .exec("stat -c '%i:%a:%h:%s' input alias ./--canonical")
            .unwrap();
        assert_eq!(after.exit_code, 0, "{after:?}");
        assert_eq!(after.stdout, before.stdout);
        let unchanged = shell
            .exec(&format!(
                "printf '{input}' | cmp - input && cmp input alias && cmp input ./--canonical"
            ))
            .unwrap();
        assert_eq!((unchanged.exit_code, unchanged.stderr.as_str()), (0, ""));
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}

#[test]
fn hexdump_rejects_invalid_long_options() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for options in [
        "--length",
        "--skip",
        "--format",
        "--unknown",
        "--canonical=yes",
        "--one-byte-hex=yes",
        "--one-byte-hex=",
        "--no-squeezing=",
        "--length=",
        "--skip=",
        "--length='' 2",
        "--skip='' 1",
        "--length ''",
        "--skip ''",
        "--format-file=fmt",
        "--format-file fmt",
        "--length=-1",
        "--skip=-1",
    ] {
        let result = shell
            .exec(&format!("printf abcdefgh | hexdump {options}"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{options}: {result:?}");
        assert!(result.stdout.is_empty(), "{options}: {result:?}");
        assert!(!result.stderr.is_empty(), "{options}: {result:?}");
        assert!(!result.used_typescript_bridge);
    }
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}
