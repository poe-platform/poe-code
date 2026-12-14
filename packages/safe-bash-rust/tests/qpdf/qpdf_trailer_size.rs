use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellOptions, commands::archive::base64_decode,
};
use std::sync::Arc;

#[test]
fn trailer_size_mismatches_warn_without_preventing_publication() {
    let fixtures = json::parse(
        include_bytes!("../fixtures/strict-catalogs.json"),
        Default::default(),
    )
    .unwrap();
    let Value::String(source) = fixtures
        .get("cases")
        .unwrap()
        .get("size")
        .unwrap()
        .get("pdf")
        .unwrap()
    else {
        panic!("PDF fixture must be a base64 string")
    };
    let source =
        String::from_utf8(base64_decode(&String::from_utf16(source).unwrap()).unwrap()).unwrap();
    // Qualified against native QPDF 11.9.0 and the 12.4.2 fixture diagnostics.
    for size in [3, 4, 12] {
        let input = source
            .replace("/Size 12", &format!("/Size {size}"))
            .into_bytes();
        for operation in ["--show-object=trailer", "--show-npages", "out.pdf"] {
            for flags in [
                "",
                "--warning-exit-0",
                "--no-warn",
                "--no-warn --warning-exit-0",
            ] {
                let fs = Arc::new(MemoryVfs::new());
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/in.pdf",
                    &input,
                    &Default::default(),
                ))
                .unwrap();
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/out.pdf",
                    b"KEEP",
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
                let command = format!("qpdf in.pdf {operation} {flags}");
                let result = shell.exec(&command).unwrap();
                let status = if size != 4 && !flags.contains("--warning-exit-0") {
                    3
                } else {
                    0
                };
                let stdout = match operation {
                    "--show-npages" => "0\n".into(),
                    "out.pdf" => String::new(),
                    _ => format!("<< /Root 1 0 R /Size {size} >>\n"),
                };
                let stderr = if size != 4 && !flags.contains("--no-warn") {
                    format!(
                        "WARNING: in.pdf: reported number of objects ({size}) is not one plus the highest object number (3)\nqpdf: operation succeeded with warnings{}\n",
                        if operation == "out.pdf" {
                            "; resulting file may have some problems"
                        } else {
                            ""
                        }
                    )
                } else {
                    String::new()
                };
                assert_eq!(
                    (result.exit_code, result.stdout, result.stderr),
                    (status, stdout, stderr),
                    "Size {size}: {command}"
                );
                assert!(!result.used_typescript_bridge);
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                        .unwrap(),
                    input
                );
                if operation == "out.pdf" {
                    let reopened = shell.exec("qpdf out.pdf --show-npages").unwrap();
                    assert_eq!(
                        (
                            reopened.exit_code,
                            reopened.stdout.as_str(),
                            reopened.stderr.as_str()
                        ),
                        (0, "0\n", "")
                    );
                } else {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            &fs.fuse(),
                            b"/out.pdf",
                            &Default::default()
                        ))
                        .unwrap(),
                        b"KEEP"
                    );
                }
            }
        }
    }
}
