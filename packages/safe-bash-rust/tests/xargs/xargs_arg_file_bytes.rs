#[path = "../support/fuse_async.rs"]
mod fuse_async;

use fuse_async::block_on;
use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn xargs_argument_files_preserve_bytes_and_file_handles() {
    for view in ["memory", "mount", "overlay"] {
        let memory = Arc::new(MemoryVfs::new().fuse());
        let fs: Arc<dyn FuseFileSystem> = match view {
            "mount" => Arc::new(
                MountFuse::new(vec![FuseMount {
                    path: "/".into(),
                    core: memory,
                    read_only: false,
                }])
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
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for bytes in [
            b"\x80".as_slice(),
            b"\xff",
            b"\x80\xff",
            b"\xe2\x82",
            "éλ".as_bytes(),
            "\u{fffd}".as_bytes(),
            b"ASCII",
            b"\x80\0\xff\0\xef\xbf\xbd",
        ] {
            let mut input = bytes.to_vec();
            input.push(0);
            block_on(write_fuse_file(
                fs.as_ref(),
                b"/arguments",
                &input,
                &Default::default(),
            ))
            .unwrap();
            block_on(write_fuse_file(
                fs.as_ref(),
                b"/report",
                b"",
                &Default::default(),
            ))
            .unwrap();
            let setup = shell
                .exec(
                    "chmod 640 /arguments /report; ln /arguments /alias; ln /report /report-alias",
                )
                .unwrap();
            assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
            for source in [
                "-a /arguments",
                "-a/arguments",
                "--arg-file=/arguments",
                "< /arguments",
                "pipe",
            ] {
                for replacement in ["", "-I{}"] {
                    let previous_report =
                        block_on(read_fuse_file(fs.as_ref(), b"/report", &Default::default()))
                            .unwrap();
                    let mut reader = block_on(read_fuse_file_stream(
                        fs.as_ref(),
                        b"/alias",
                        &Default::default(),
                    ))
                    .unwrap();
                    let mut report = block_on(read_fuse_file_stream(
                        fs.as_ref(),
                        b"/report-alias",
                        &Default::default(),
                    ))
                    .unwrap();
                    let command = format!(
                        "xargs -0 {replacement} {} printf '%s\\0' {} > /report",
                        if source == "pipe" { "" } else { source },
                        if replacement.is_empty() { "" } else { "'{}'" }
                    );
                    let command = if source == "pipe" {
                        format!("cat /arguments | {command}")
                    } else {
                        command
                    };
                    let result = shell.exec(&command).unwrap();
                    assert_eq!(
                        (result.exit_code, result.stderr.as_str()),
                        (0, ""),
                        "{view}: {command}"
                    );
                    assert!(!result.used_typescript_bridge);
                    let output = report
                        .by_ref()
                        .collect::<Result<Vec<_>, _>>()
                        .unwrap()
                        .concat();
                    assert_eq!(
                        output, previous_report,
                        "retained snapshot: {view}: {command}"
                    );
                    assert_eq!(
                        block_on(read_fuse_file(fs.as_ref(), b"/report", &Default::default()))
                            .unwrap(),
                        input,
                        "{view}: {command}"
                    );
                    assert_eq!(
                        reader
                            .by_ref()
                            .collect::<Result<Vec<_>, _>>()
                            .unwrap()
                            .concat(),
                        input
                    );
                    reader.close().unwrap();
                    report.close().unwrap();
                    for path in [b"/arguments".as_slice(), b"/report"] {
                        let mut resolved =
                            resolve_fuse_path(fs.as_ref(), path, &Default::default()).unwrap();
                        assert_eq!(resolved.entry.stat.metadata.mode & 0o777, 0o640);
                        assert_eq!(resolved.entry.stat.metadata.nlink, Some(2));
                        resolved.forget().unwrap();
                    }
                }
            }
            let cleanup = shell
                .exec("rm /arguments /alias /report /report-alias")
                .unwrap();
            assert_eq!((cleanup.exit_code, cleanup.stderr.as_str()), (0, ""));
        }
        drop(shell);
        block_on(fs.destroy()).unwrap();
    }
}
