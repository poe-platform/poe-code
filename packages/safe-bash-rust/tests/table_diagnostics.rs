use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::collections::BTreeMap;
use std::sync::Arc;

#[test]
fn table_rejections_preserve_diagnostics_and_empty_output() {
    for captured in [false, true] {
        for (command, stderr) in [
            (
                "join --nochi /left /right",
                "join: EINVAL: unsupported option --nochi\n",
            ),
            (
                "join --he /left /right",
                "join: EINVAL: unsupported option --he\n",
            ),
            (
                "comm directory right",
                "comm: EISDIR: illegal operation on a directory '/directory'\n",
            ),
        ] {
            let fs = MemoryVfs::new();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/left",
                b"a\n",
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/right",
                b"a\n",
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(mkdir_fuse_path(
                &fs.fuse(),
                b"/directory",
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            ))
            .unwrap();
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    cwd: Some("/".into()),
                    env: BTreeMap::from([("LC_ALL".into(), "C".into())]),
                    mode: BackendMode::NativeOnly,
                },
            );
            let script = if captured {
                format!("value=$({command}); status=$?; printf '%s' \"$value\"; exit \"$status\"")
            } else {
                command.into()
            };
            let result = shell.exec(&script).unwrap();
            assert_eq!(result.exit_code, 1, "{script}: {}", result.stderr);
            assert_eq!(result.stdout, "", "{script}");
            assert_eq!(result.stderr, stderr, "{script}");
        }
    }
}
