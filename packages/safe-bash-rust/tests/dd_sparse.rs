use mcp_protocol_rust::json::{Value, parse};
use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions, VfsEntryKind};
use std::sync::Arc;

fn text(value: &Value) -> String {
    let Value::String(value) = value else {
        panic!("expected string")
    };
    String::from_utf16(value).unwrap()
}

#[test]
fn dd_sparse_matches_recorded_native_bytes_metadata_and_cleanup() {
    // GNU dd 9.11 minimized cases and coreutils extension/reblocking controls.
    let Value::Array(cases) = parse(
        include_bytes!("fixtures/dd-sparse.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("expected cases")
    };
    assert_eq!(cases.len(), 34);
    let mut mismatches = Vec::new();
    for profile in ["memory", "mount", "overlay"] {
        for case in &cases {
            let name = format!("{profile}/{}", text(case.get("name").unwrap()));
            let lower = Arc::new(MemoryVfs::new().fuse());
            let upper = Arc::new(MemoryVfs::new().fuse());
            let fs: Arc<dyn FuseFileSystem> = match profile {
                "mount" => Arc::new(
                    MountFuse::new(vec![FuseMount {
                        path: "/".into(),
                        core: upper.clone(),
                        read_only: false,
                    }])
                    .unwrap(),
                ),
                "overlay" => Arc::new(OverlayFuse::new(lower.clone(), upper.clone()).unwrap()),
                _ => upper.clone(),
            };
            let mut shell = Shell::new(
                fs.clone(),
                ShellOptions {
                    cwd: Some("/".into()),
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let result = shell.exec(&text(case.get("script").unwrap())).unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{name}"
            );
            assert_eq!(result.stdout, text(case.get("stdout").unwrap()), "{name}");
            assert!(!result.used_typescript_bridge, "{name}");
            let Value::Array(files) = case.get("files").unwrap() else {
                panic!("expected files")
            };
            for file in files {
                let Value::Array(fields) = file else {
                    panic!("expected file")
                };
                let path = format!("/{}", text(&fields[0]));
                let stat = stat_fuse_path(fs.as_ref(), path.as_bytes(), &Default::default());
                if fields.len() == 1 {
                    assert!(stat.unwrap_err().starts_with("ENOENT:"), "{name}/{path}");
                    continue;
                }
                let stat = stat.unwrap();
                assert_eq!(stat.metadata.kind, VfsEntryKind::File, "{name}/{path}");
                assert_eq!(
                    Value::Number((stat.metadata.mode & 0o7777) as f64),
                    fields[1],
                    "{name}/{path}"
                );
                assert_eq!(
                    Value::Number(stat.metadata.nlink.unwrap() as f64),
                    fields[2],
                    "{name}/{path}"
                );
                let bytes = run_fuse_future(read_fuse_file(
                    fs.as_ref(),
                    path.as_bytes(),
                    &Default::default(),
                ))
                .unwrap();
                let expected = text(&fields[3]);
                let expected: Vec<u8> = (0..expected.len())
                    .step_by(2)
                    .map(|i| u8::from_str_radix(&expected[i..i + 2], 16).unwrap())
                    .collect();
                if bytes != expected {
                    mismatches.push(format!("{name}/{path}: {bytes:?} != {expected:?}"));
                }
            }
            let cleanup = shell
                .exec("rm -f input output alias reader status; find . -type f")
                .unwrap();
            assert_eq!(
                (
                    cleanup.exit_code,
                    cleanup.stdout.as_str(),
                    cleanup.stderr.as_str()
                ),
                (0, "", ""),
                "{name}"
            );
            drop(shell);
            run_fuse_future(fs.destroy()).unwrap();
            if profile != "memory" {
                run_fuse_future(upper.destroy()).unwrap();
            }
            run_fuse_future(lower.destroy()).unwrap();
        }
    }
    assert!(
        mismatches.is_empty(),
        "{} mismatched files:\n{}",
        mismatches.len(),
        mismatches.join("\n")
    );
}
