use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn input(name: &str) -> Vec<u8> {
    let fixtures = json::parse(
        include_bytes!("../../pdf-ast/src/fixtures/xref-cycles.json"),
        Default::default(),
    )
    .unwrap();
    let Value::String(pdf) = fixtures.get(name).unwrap() else {
        panic!("PDF fixture")
    };
    String::from_utf16(pdf).unwrap().into_bytes()
}

#[test]
fn xref_cycles_reconstruct_latest_content_with_warnings() {
    // Recorded QPDF 12.4.2 outcomes, including the valid older-object control.
    for name in [
        "loop-self-sparse",
        "loop-full-table",
        "loop-two-revisions",
        "loop-acyclic-control",
        "incremental-shadow-old-entry",
    ] {
        let input = input(name);
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            &input,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let damaged = name.starts_with("loop-") && name != "loop-acyclic-control";
        for mode in ["out.pdf", "--pages . 1 -- out.pdf", "--check"] {
            for flag in ["", "--warning-exit-0"] {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/out.pdf",
                    b"KEEP",
                    &Default::default(),
                ))
                .unwrap();
                let result = shell.exec(&format!("qpdf {flag} in.pdf {mode}")).unwrap();
                assert_eq!(
                    result.exit_code,
                    if damaged && flag.is_empty() { 3 } else { 0 },
                    "{name} {mode}: {result:?}"
                );
                assert_eq!(
                    result
                        .stderr
                        .contains("loop detected following xref tables"),
                    damaged,
                    "{name}: {}",
                    result.stderr
                );
                assert_eq!(
                    result
                        .stderr
                        .contains("Attempting to reconstruct cross-reference table"),
                    damaged
                );
                assert_eq!(
                    result
                        .stdout
                        .contains("No syntax or stream encoding errors"),
                    mode == "--check" && !damaged
                );
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                        .unwrap(),
                    input
                );
                if mode == "--check" {
                    continue;
                }
                let check = shell.exec("qpdf --check out.pdf").unwrap();
                assert_eq!((check.exit_code, check.stderr.as_str()), (0, ""));
                let decoded = shell
                    .exec("qpdf out.pdf decoded.pdf --stream-data=uncompress")
                    .unwrap();
                assert_eq!(decoded.exit_code, 0, "{decoded:?}");
                let output = run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/decoded.pdf",
                    &Default::default(),
                ))
                .unwrap();
                let output = String::from_utf8_lossy(&output);
                let original = name == "incremental-shadow-old-entry";
                assert!(
                    output.contains(if original {
                        "(ORIGINAL CONTENT)"
                    } else {
                        "(UPDATED CONTENT)"
                    }),
                    "{output}"
                );
                assert!(output.contains(if original {
                    "0 0.3 0.7 rg 20 20 100 30 re f"
                } else {
                    "0.7 0.1 0 rg 20 20 100 30 re f"
                }));
                assert!(
                    output.contains("/MediaBox [ 0 0 240 150 ]")
                        || output.contains("/MediaBox [0 0 240 150]"),
                    "{output}"
                );
            }
        }
    }
}

#[test]
fn xref_cycle_resource_refusals_preserve_inputs_and_destinations() {
    let input = input("loop-two-revisions");
    for limits in [
        ShellLimits {
            max_pdf_parser_tokens: 5,
            ..Default::default()
        },
        ShellLimits {
            max_memory_bytes: 512,
            ..Default::default()
        },
        ShellLimits {
            max_output_bytes: 256,
            ..Default::default()
        },
    ] {
        let fs = Arc::new(MemoryVfs::new());
        for (path, bytes) in [
            (b"/in.pdf".as_slice(), input.as_slice()),
            (b"/out.pdf", b"KEEP"),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                bytes,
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
        shell.set_limits(limits);
        let result = shell.exec("qpdf --warning-exit-0 in.pdf out.pdf");
        assert!(
            result.is_err() || result.as_ref().unwrap().exit_code == 2,
            "{result:?}"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
}
