use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn full_decoded_font_names_preserve_alignment_and_object_identity() {
    let pdf = include_bytes!("../../safe-bash-command-pdfinfo/src/fixtures/pdffonts-long-name.pdf");
    // Recorded Poppler 26.12 table, retaining subset=yes without host substitution.
    let expected =
        include_str!("../../safe-bash-command-pdfinfo/src/fixtures/pdffonts-long-name.txt");
    let fs = Arc::new(MemoryVfs::new());
    let sentinel = b"preserve this output\n";
    for (path, bytes) in [
        (b"/a.pdf".as_slice(), pdf.as_slice()),
        (b"/out.txt", sentinel),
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
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("pdffonts /a.pdf").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(result.stderr.is_empty());
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.stdout, expected);
    for (path, bytes) in [
        (b"/a.pdf".as_slice(), pdf.as_slice()),
        (b"/out.txt", sentinel),
    ] {
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
            bytes
        );
    }
}
