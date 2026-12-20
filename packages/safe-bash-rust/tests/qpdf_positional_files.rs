use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn rewrite_validates_filenames_before_publishing() {
    let input = include_bytes!("fixtures/qpdf-rewrite.pdf");
    for argument_file in [false, true] {
        for excess in [false, true] {
            let fs = Arc::new(MemoryVfs::new());
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            assert_eq!(shell.exec("mkdir /scratch").unwrap().exit_code, 0);
            let args = if excess {
                "input.pdf\nfirst.pdf\nextra.pdf\n"
            } else {
                "input.pdf\nfirst.pdf\n"
            };
            let files = [
                ("/input.pdf", input.as_slice()),
                ("/first.pdf", b"FIRST".as_slice()),
                ("/extra.pdf", b"EXTRA".as_slice()),
                ("/keep", b"KEEP".as_slice()),
                ("/job args.txt", args.as_bytes()),
            ];
            for (name, bytes) in files {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    name.as_bytes(),
                    bytes,
                    &Default::default(),
                ))
                .unwrap();
            }
            let before = read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap();
            let command = if argument_file {
                "qpdf '@job args.txt'".to_string()
            } else {
                format!("qpdf {}", args.replace('\n', " "))
            };
            let result = shell.exec(&format!("TMPDIR=/scratch {command}")).unwrap();
            assert!(!result.used_typescript_bridge);
            assert_eq!(result.exit_code, if excess { 2 } else { 0 }, "{result:?}");
            assert_eq!(result.stdout, "");
            assert_eq!(
                result.stderr,
                if excess {
                    "qpdf: unknown argument extra.pdf\n"
                } else {
                    ""
                }
            );
            for (name, bytes) in files {
                let actual = run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    name.as_bytes(),
                    &Default::default(),
                ))
                .unwrap();
                if name == "/first.pdf" && !excess {
                    assert!(actual.starts_with(b"%PDF-"));
                    let count = shell.exec("qpdf first.pdf --show-npages").unwrap();
                    assert_eq!(
                        (
                            count.exit_code,
                            count.stdout.as_str(),
                            count.stderr.as_str()
                        ),
                        (0, "2\n", "")
                    );
                } else {
                    assert_eq!(actual, bytes, "{name}");
                }
            }
            let after = read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap();
            assert_eq!(
                before.iter().map(|entry| &entry.name).collect::<Vec<_>>(),
                after.iter().map(|entry| &entry.name).collect::<Vec<_>>()
            );
            assert!(
                read_fuse_directory(&fs.fuse(), b"/scratch", &Default::default())
                    .unwrap()
                    .is_empty()
            );
        }
    }
}
