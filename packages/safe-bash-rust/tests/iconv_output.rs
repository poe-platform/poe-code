use safe_bash_rust::vfs::{
    bytes_to_stream_string,
    fuse::FuseFileSystem,
    mount::{FuseMount, MountFuse},
    overlay::OverlayFuse,
};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shells() -> [Shell; 3] {
    let filesystems: [Arc<dyn FuseFileSystem>; 3] = [
        Arc::new(MemoryVfs::new().fuse()),
        Arc::new(
            MountFuse::new(vec![FuseMount {
                path: "/".into(),
                core: Arc::new(MemoryVfs::new().fuse()),
                read_only: false,
            }])
            .unwrap(),
        ),
        Arc::new(
            OverlayFuse::new(
                Arc::new(MemoryVfs::new().fuse()),
                Arc::new(MemoryVfs::new().fuse()),
            )
            .unwrap(),
        ),
    ];
    filesystems.map(|fs| {
        Shell::new(
            fs,
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        )
    })
}

#[test]
fn iconv_reports_output_failures_and_preserves_inputs() {
    for mut shell in shells() {
        for input in ["DATA", "é😀", ""] {
            let setup = shell
                .exec(&format!(
                    "printf '%s' '{input}' >input && mkdir folder && printf KEEP >plain"
                ))
                .unwrap();
            assert_eq!(setup.exit_code, 0, "{setup:?}");
            for (option, target, reason) in [
                ("-o", "missing/output", "ENOENT"),
                ("--output", "folder", "EISDIR"),
                ("--output=", "plain/child", "ENOTDIR"),
            ] {
                let result = shell
                    .exec(&format!(
                        "iconv -s -f UTF-8 -t UTF-16LE {option}{target_space}{target} input",
                        target_space = if option.ends_with('=') { "" } else { " " },
                    ))
                    .unwrap();
                assert_eq!(result.exit_code, 1, "{input:?}, {target}: {result:?}");
                assert_eq!(result.stdout, "", "{result:?}");
                assert!(result.stderr.starts_with("iconv: "), "{result:?}");
                assert!(result.stderr.contains("output file"), "{result:?}");
                assert!(result.stderr.contains(target), "{result:?}");
                assert!(result.stderr.contains(reason), "{result:?}");
                assert!(!result.used_typescript_bridge);
            }
            let preserved = shell
                .exec("test -d folder && test ! -e missing && cat input plain")
                .unwrap();
            assert_eq!(preserved.exit_code, 0, "{preserved:?}");
            assert_eq!(preserved.stdout, format!("{input}KEEP"));
            let cleanup = shell
                .exec("rm -r input folder plain && test ! -e input && test ! -e folder && test ! -e plain")
                .unwrap();
            assert_eq!(cleanup.exit_code, 0, "{cleanup:?}");
        }
    }
}

#[test]
fn iconv_creates_overwrites_and_writes_stdout_with_exact_bytes() {
    for mut shell in shells() {
        for input in ["DATA", "é😀", ""] {
            let expected = bytes_to_stream_string(
                &input
                    .encode_utf16()
                    .flat_map(u16::to_le_bytes)
                    .collect::<Vec<_>>(),
            );
            let setup = shell
                .exec(&format!(
                    "printf '%s' '{input}' >input && printf 'long existing output' >existing && chmod 640 existing"
                ))
                .unwrap();
            assert_eq!(setup.exit_code, 0, "{setup:?}");
            for target in ["created", "existing", "-"] {
                let result = shell
                    .exec(&format!("iconv -f UTF-8 -t UTF-16LE -o {target} input"))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{input:?}, {target}: {result:?}");
                assert_eq!(result.stderr, "", "{result:?}");
                assert!(!result.used_typescript_bridge);
                if target == "-" {
                    assert_eq!(result.stdout, expected);
                } else {
                    assert_eq!(result.stdout, "");
                    let output = shell.exec(&format!("cat {target}")).unwrap();
                    assert_eq!(output.exit_code, 0, "{output:?}");
                    assert_eq!(output.stdout, expected);
                }
            }
            let preserved = shell.exec("stat -c %a existing && cat input").unwrap();
            assert_eq!(preserved.exit_code, 0, "{preserved:?}");
            assert_eq!(preserved.stdout, format!("640\n{input}"));
            let cleanup = shell
                .exec("rm input created existing && test ! -e input && test ! -e created && test ! -e existing")
                .unwrap();
            assert_eq!(cleanup.exit_code, 0, "{cleanup:?}");
        }
    }
}
