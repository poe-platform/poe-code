use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn paste_unicode_and_empty_stream_profile() {
    for separator in ["\n", "\0"] {
        for locale in ["C", "POSIX", "C.UTF-8"] {
            let fs = MemoryVfs::new();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/rows",
                format!("a{separator}b{separator}c{separator}").as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/empty",
                b"",
                &Default::default(),
            ))
            .unwrap();
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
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
                ("-s /empty", String::new()),
                ("-s - -", String::new()),
                (
                    "-s /rows /empty /rows",
                    format!("a\tb\tc{separator}a\tb\tc{separator}"),
                ),
            ] {
                let command = format!("LC_ALL={locale} paste {zero} {args} > /result");
                let result = shell.exec(&command).unwrap();
                assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
                assert_eq!(result.stderr, "", "{command}");
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/result", &Default::default()))
                        .unwrap(),
                    expected.as_bytes(),
                    "{command}"
                );
            }
            let result = shell
                .exec(&format!(
                    "cat /rows | LC_ALL={locale} paste {zero} -sd 'é😀' - - > /result"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/result", &Default::default()))
                    .unwrap(),
                format!("aéb😀c{separator}").as_bytes()
            );
        }
    }
}
