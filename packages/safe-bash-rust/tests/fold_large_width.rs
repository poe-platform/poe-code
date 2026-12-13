use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, FuseMount, MemoryVfs, MountFuse, OverlayFuse, Shell, ShellOptions,
};
use std::sync::Arc;

#[test]
fn fold_accepts_documented_widths_across_filesystems() {
    for profile in ["memory", "mount", "overlay"] {
        let memory = Arc::new(MemoryVfs::new().fuse());
        let fs: Arc<dyn FuseFileSystem> = match profile {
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
            _ => memory,
        };
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/work".into()),
                env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        let setup = shell.exec("printf 'abc def ghi\\n' >input").unwrap();
        assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
        let before = stat_fuse_path(fs.as_ref(), b"/work/input", &Default::default()).unwrap();

        // Recorded GNU coreutils results: large widths preserve input; width 4 wraps it.
        for (options, expected) in [
            ("-w 9007199254740992", "abc def ghi\n"),
            ("-w 18446744073709551606", "abc def ghi\n"),
            ("--width=18446744073709551606", "abc def ghi\n"),
            ("-w+18446744073709551606", "abc def ghi\n"),
            ("-9007199254740992", "abc def ghi\n"),
            ("-b -w18446744073709551606", "abc def ghi\n"),
            ("-c -s -w18446744073709551606", "abc def ghi\n"),
            ("-w4", "abc \ndef \nghi\n"),
            ("-w ' 4'", "abc \ndef \nghi\n"),
            ("-w'\t4'", "abc \ndef \nghi\n"),
            ("--width '\n4'", "abc \ndef \nghi\n"),
            ("--width='\r4'", "abc \ndef \nghi\n"),
            ("--wi='\x0b4'", "abc \ndef \nghi\n"),
            ("-bw'\x0c4'", "abc \ndef \nghi\n"),
            ("-w ' \t\r\n\x0b\x0c+004'", "abc \ndef \nghi\n"),
            ("-w ' +18446744073709551606'", "abc def ghi\n"),
        ] {
            let result = shell
                .exec(&format!("fold {options} input >report"))
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "", ""),
                "{profile}: {options}"
            );
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    fs.as_ref(),
                    b"/work/report",
                    &Default::default()
                ))
                .unwrap(),
                expected.as_bytes(),
                "{profile}: {options}"
            );
        }
        for value in [
            "",
            " \t\r\n\x0b\x0c",
            " +",
            " + 4",
            " ++4",
            " 4 ",
            " 4\t",
            " 4\r",
            " 4\n",
            " 4\x0b",
            " 4\x0c",
            "\u{a0}4",
            "\u{2003}4",
            " 4x",
            " 0",
            " -1",
            " 1.5",
            " 18446744073709551607",
            " 18446744073709551616",
            "0",
            "-1",
            "1.5",
            "18446744073709551607",
            "18446744073709551615",
            "18446744073709551616",
        ] {
            let result = shell.exec(&format!("fold -w '{value}' input")).unwrap();
            assert_eq!(
                (result.exit_code, result.stdout.as_str(), result.stderr),
                (1, "", format!("fold: invalid number '{value}'\n")),
                "{profile}: {value}"
            );
            assert!(!result.used_typescript_bridge);
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(
                fs.as_ref(),
                b"/work/input",
                &Default::default()
            ))
            .unwrap(),
            b"abc def ghi\n"
        );
        let after = stat_fuse_path(fs.as_ref(), b"/work/input", &Default::default()).unwrap();
        assert_eq!(after.metadata.identity, before.metadata.identity);
        assert_eq!(after.metadata.kind, before.metadata.kind);
        assert_eq!(after.metadata.mode, before.metadata.mode);
        assert_eq!(after.metadata.nlink, before.metadata.nlink);
        assert_eq!(after.mtime_ns, before.mtime_ns);
        assert_eq!(after.ctime_ns, before.ctime_ns);
        let cleanup = shell.exec("rm input report; find . -type f").unwrap();
        assert_eq!(
            (
                cleanup.exit_code,
                cleanup.stdout.as_str(),
                cleanup.stderr.as_str()
            ),
            (0, "", "")
        );
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}
