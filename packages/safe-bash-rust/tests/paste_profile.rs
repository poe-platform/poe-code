use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn paste_unicode_and_empty_stream_profile() {
    for profile in ["memory", "mount", "overlay"] {
        for separator in ["\n", "\0"] {
            for locale in ["C", "POSIX", "C.UTF-8"] {
                let memory = Arc::new(MemoryVfs::new().fuse());
                let fs: Arc<dyn FuseFileSystem> = match profile {
                    "memory" => memory,
                    "mount" => Arc::new(
                        MountFuse::new(vec![FuseMount {
                            path: "/".into(),
                            core: memory,
                            read_only: false,
                        }])
                        .unwrap(),
                    ),
                    "overlay" => Arc::new(
                        OverlayFuse::new(memory, Arc::new(MemoryVfs::new().fuse())).unwrap(),
                    ),
                    _ => unreachable!(),
                };
                run_fuse_future(write_fuse_file(
                    fs.as_ref(),
                    b"/rows",
                    format!("a{separator}b{separator}c{separator}").as_bytes(),
                    &Default::default(),
                ))
                .unwrap();
                run_fuse_future(write_fuse_file(
                    fs.as_ref(),
                    b"/empty",
                    b"",
                    &Default::default(),
                ))
                .unwrap();
                let mut shell = Shell::new(
                    fs.clone(),
                    ShellOptions {
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                let zero = if separator == "\0" { "-z" } else { "" };
                for (args, expected) in [
                    ("-sd 'é😀' /rows", format!("aéb😀c{separator}")),
                    (
                        "-d 'é😀' /rows /rows /rows",
                        format!("aéa😀a{separator}béb😀b{separator}céc😀c{separator}"),
                    ),
                    ("/empty", String::new()),
                    ("-s /empty", separator.to_string()),
                    ("-s /empty /empty", separator.repeat(2)),
                    ("-s -", separator.to_string()),
                    ("-s - -", separator.repeat(2)),
                    (
                        "-s /rows /empty /rows",
                        format!("a\tb\tc{separator}{separator}a\tb\tc{separator}"),
                    ),
                ] {
                    let command = format!("LC_ALL={locale} paste {zero} {args} > /result");
                    let result = shell.exec(&command).unwrap();
                    assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
                    assert_eq!(result.stderr, "", "{profile}: {command}");
                    assert!(!result.used_typescript_bridge);
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            fs.as_ref(),
                            b"/result",
                            &Default::default()
                        ))
                        .unwrap(),
                        expected.as_bytes(),
                        "{profile}: {command}"
                    );
                }
                let result = shell
                    .exec(&format!(
                        "cat /rows | LC_ALL={locale} paste {zero} -sd 'é😀' - - > /result"
                    ))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                assert_eq!(result.stderr, "");
                assert_eq!(
                    run_fuse_future(read_fuse_file(fs.as_ref(), b"/result", &Default::default()))
                        .unwrap(),
                    format!("aéb😀c{separator}{separator}").as_bytes()
                );
                assert!(!result.used_typescript_bridge);
                drop(shell);
                run_fuse_future(fs.destroy()).unwrap();
            }
        }
    }
}
