use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};

#[test]
fn xmllint_distinguishes_invalid_xml_from_missing_files() {
    let (mut shell, fs) = Shell::with_memory_fs();
    // Current xmllint reports malformed XML as 4 and missing files as 1.
    for bytes in [
        &b""[..],
        &b"<r></wrong>"[..],
        &b"<?xml version=\"1.0\" encoding=\"UTF-16\"?><r/>"[..],
        &[0xff][..],
        &[0xff, 0xfe, 0x3c][..],
        &[0xfe, 0xff, 0xd8, 0][..],
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input",
            bytes,
            &Default::default(),
        ))
        .unwrap();
        for source in [
            "xmllint --noout /input",
            "xmllint --noout < /input",
            "xmllint --xpath '/' /input",
        ] {
            let result = shell.exec(source).unwrap();
            assert_eq!(result.exit_code, 4, "{source}: {bytes:?}: {result:?}");
            assert_eq!(result.stdout, "");
            assert!(result.stderr.starts_with("xmllint: "), "{result:?}");
            assert!(!result.used_typescript_bridge);
        }
    }
    let missing = shell.exec("xmllint --noout /missing").unwrap();
    assert_eq!(missing.exit_code, 1, "{missing:?}");
    assert_eq!(missing.stdout, "");
    assert!(!missing.stderr.is_empty());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input",
        b"<r/>",
        &Default::default(),
    ))
    .unwrap();
    let valid = shell.exec("xmllint --noout /input").unwrap();
    assert_eq!(
        (
            valid.exit_code,
            valid.stdout.as_str(),
            valid.stderr.as_str()
        ),
        (0, "", "")
    );
}
