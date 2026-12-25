use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

// Exact UTF-8 Text export bytes recorded with @matbee/libreoffice-converter 2.7.2.
// Reference tools are not invoked by these tests.
fn check(input: &str, expected: &[u8]) {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/sample.rtf",
        input.as_bytes(),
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
    let result = shell
        .exec("LC_ALL=C.UTF-8 soffice --headless --convert-to txt:Text sample.rtf")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let output = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/sample.txt",
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(output, expected);
}

#[test]
fn one_paragraph() {
    check(
        r"{\rtf1\ansi Hello from LibreOffice.}",
        b"\xef\xbb\xbfHello from LibreOffice.\n",
    );
}

#[test]
fn two_paragraphs() {
    check(
        r"{\rtf1\ansi Hello from LibreOffice.\par Second paragraph.}",
        b"\xef\xbb\xbfHello from LibreOffice.\nSecond paragraph.\n",
    );
}

#[test]
fn explicit_empty_paragraphs() {
    check(
        r"{\rtf1\ansi \par First\par\par\par Last}",
        b"\xef\xbb\xbf\nFirst\n\n\nLast\n",
    );
}

#[test]
fn empty_document() {
    check(r"{\rtf1\ansi }", b"\xef\xbb\xbf\n");
}

#[test]
fn trailing_paragraph_terminators() {
    check(r"{\rtf1\ansi First\par}", b"\xef\xbb\xbfFirst\n");
    check(r"{\rtf1\ansi First\par\par}", b"\xef\xbb\xbfFirst\n\n");
    check(r"{\rtf1\ansi \par\par}", b"\xef\xbb\xbf\n\n");
}
