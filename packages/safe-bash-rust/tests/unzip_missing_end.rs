use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn unzip_missing_end_record_returns_status_9_without_extracting() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("printf ok > file; zip -q a.zip file; rm file")
            .unwrap()
            .exit_code,
        0
    );
    let bytes =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/a.zip", &Default::default())).unwrap();
    // Recorded Info-ZIP UnZip 6.00 result; no reference process runs in this test.
    let stderr = concat!(
        "[a.zip]\n",
        "  End-of-central-directory signature not found.  Either this file is not\n",
        "  a zipfile, or it constitutes one disk of a multi-part archive.  In the\n",
        "  latter case the central directory and zipfile comment will be found on\n",
        "  the last disk(s) of this archive.\n"
    );
    let files = shell.exec("ls").unwrap().stdout;
    for input in [
        &bytes[..bytes.len() - 22],
        &bytes[..bytes.len() - 8],
        b"not a zip",
        b"",
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/a.zip",
            input,
            &Default::default(),
        ))
        .unwrap();
        for (command, stdout) in [("unzip -p a.zip", ""), ("unzip -p a", "")] {
            let result = shell.exec(command).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (9, stdout, stderr),
                "{command}"
            );
            assert!(!result.used_typescript_bridge);
        }
        assert_eq!(shell.exec("unzip -qq a.zip").unwrap().exit_code, 9);
        assert_eq!(shell.exec("ls").unwrap().stdout, files);
    }

    // A complete directory must still allow healthy members and reject bad ones normally.
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/a.zip",
        &bytes,
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("unzip -p a.zip").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "ok", "")
    );
    let mut broken = bytes;
    broken[0] = 0;
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/a.zip",
        &broken,
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("unzip -p a.zip").unwrap();
    assert_eq!(result.exit_code, 2);
    assert!(!result.stderr.contains("End-of-central-directory"));
}
