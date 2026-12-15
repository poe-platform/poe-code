use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn input_handles_are_unique_but_source_files_need_not_be() {
    let a =
        include_bytes!("../../safe-bash-command-pdftk/src/fixtures/label-metadata.pdf").as_slice();
    let b =
        include_bytes!("../../safe-bash-command-pdftk/src/fixtures/destinationless.pdf").as_slice();
    for (arguments, duplicate) in [
        ("A=a.pdf A=b.pdf cat A", Some("A=b.pdf")),
        ("A=a.pdf A=a.pdf cat A", Some("A=a.pdf")),
        ("AE=a.pdf B=b.pdf AE=b.pdf cat AE", Some("AE=b.pdf")),
        ("A=a.pdf B=a.pdf shuffle A1 B2", None),
        ("A=a.pdf AE=b.pdf cat AE1 A2", None),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        assert_eq!(shell.exec("cd /").unwrap().exit_code, 0);
        for (path, bytes) in [
            (b"/a.pdf".as_slice(), a),
            (b"/b.pdf", b),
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
        let result = shell
            .exec(&format!("pdftk {arguments} output out.pdf"))
            .unwrap();
        assert!(!result.used_typescript_bridge);
        for (path, bytes) in [(b"/a.pdf".as_slice(), a), (b"/b.pdf", b)] {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                bytes
            );
        }
        if let Some(duplicate) = duplicate {
            assert_eq!(result.exit_code, 1, "{arguments}: {result:?}");
            assert_eq!(
                result.stderr,
                format!(
                    "Error: Handle given here:\n      {duplicate}\n   is already associated with:\n      a.pdf\n   Exiting.\n"
                )
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                    .unwrap(),
                b"KEEP"
            );
        } else {
            assert_eq!(result.exit_code, 0, "{arguments}: {result:?}");
            let report = shell.exec("pdftk out.pdf dump_data").unwrap();
            assert_eq!(report.exit_code, 0, "{report:?}");
            assert!(report.stdout.contains("NumberOfPages: 2\n"));
        }
    }
}
