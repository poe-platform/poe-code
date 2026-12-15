use safe_bash_rust::MemoryVfs;
use safe_bash_rust::budget::ExecutionBudget;
use safe_bash_rust::commands::archive::try_run_archive_command;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};

#[test]
fn null_unicode_maps_are_absent_without_changing_other_font_fields() {
    // Recorded Poppler 24.02 rows; embedded fixtures share one font through nested Forms.
    for (input, row) in [
        (
            include_bytes!("../../pdf-ast/src/fixtures/font-unicode/absent.pdf").as_slice(),
            "ABCDEF+TestTTF-Regular               TrueType          WinAnsi          yes yes no       7  0",
        ),
        (
            include_bytes!("../../pdf-ast/src/fixtures/font-unicode/direct-null.pdf").as_slice(),
            "ABCDEF+TestTTF-Regular               TrueType          WinAnsi          yes yes no       7  0",
        ),
        (
            include_bytes!("../../pdf-ast/src/fixtures/font-unicode/indirect-null.pdf").as_slice(),
            "ABCDEF+TestTTF-Regular               TrueType          WinAnsi          yes yes no       8  0",
        ),
        (
            include_bytes!("../../pdf-ast/src/fixtures/font-unicode/valid-cmap.pdf").as_slice(),
            "ABCDEF+TestTTF-Regular               TrueType          WinAnsi          yes yes yes      8  0",
        ),
        (
            include_bytes!("../../pdf-ast/src/fixtures/font-unicode/nonsubset.pdf").as_slice(),
            "TestTTF-Regular                      TrueType          WinAnsi          yes no  yes      8  0",
        ),
        (
            include_bytes!("../../pdf-ast/src/fixtures/font-unicode/nonembedded-null.pdf")
                .as_slice(),
            "Helvetica                            Type 1            WinAnsi          no  no  no       5  0",
        ),
    ] {
        let fs = MemoryVfs::new().fuse();
        run_fuse_future(write_fuse_file(&fs, b"/in.pdf", input, &Default::default())).unwrap();
        let result = try_run_archive_command(
            "pdffonts",
            &["/in.pdf".into()],
            "",
            "/",
            &Default::default(),
            &fs,
            &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(result.stderr.is_empty(), "{}", result.stderr);
        assert_eq!(result.stdout.lines().skip(2).collect::<Vec<_>>(), [row]);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/in.pdf", &Default::default())).unwrap(),
            input
        );
    }
}
