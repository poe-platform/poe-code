use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn unsupported_pptx_output_never_publishes_html_or_replaces_a_file() {
    for options in [
        "-t pptx -o result.pptx",
        "--to=pptx -o result.pptx",
        "--write=pptx -o result.pptx",
        "-w pptx -o result.pptx",
        "-t PPTX -o result.pptx",
        "-t pptx",
        "-t pptx -o -",
        "-o result.pptx",
    ] {
        for existing in [false, true] {
            let fs = MemoryVfs::new();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/ledger.md",
                b"# Ledger\n\nQuarterly total 950.\n",
                &Default::default(),
            ))
            .unwrap();
            if existing {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/result.pptx",
                    b"existing presentation",
                    &Default::default(),
                ))
                .unwrap();
            }
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    cwd: Some("/".into()),
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let result = shell
                .exec(&format!("pandoc -f markdown {options} ledger.md"))
                .unwrap();
            assert_eq!(result.exit_code, 2, "{options}: {result:?}");
            assert!(result.stderr.contains("E_FORMAT:"), "{result:?}");
            assert!(result.stdout.is_empty(), "{options}: {result:?}");
            if existing {
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/result.pptx",
                        &Default::default()
                    ))
                    .unwrap(),
                    b"existing presentation",
                    "{options}"
                );
            } else {
                assert!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/result.pptx",
                        &Default::default()
                    ))
                    .is_err(),
                    "{options}"
                );
            }
        }
    }
}

#[test]
fn native_pandoc_does_not_advertise_a_pptx_writer() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for command in ["pandoc --list-output-formats", "pandoc --help"] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        let output_formats = result
            .stdout
            .split_once("Output formats:\n")
            .map_or(result.stdout.as_str(), |(_, formats)| formats);
        assert!(!output_formats.lines().any(|format| format == "pptx"));
        assert!(output_formats.lines().any(|format| format == "html"));
    }
}
