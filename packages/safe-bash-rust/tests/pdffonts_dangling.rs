use safe_bash_rust::MemoryVfs;
use safe_bash_rust::budget::ExecutionBudget;
use safe_bash_rust::commands::archive::try_run_archive_command;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};

#[test]
fn damaged_font_inventory_fails_without_rejecting_metadata_or_changing_input() {
    for (name, input) in [
        (
            "dangling-font",
            include_bytes!("../../pdf-ast/src/fixtures/font-resources/dangling-font.pdf")
                .as_slice(),
        ),
        (
            "clean",
            include_bytes!("../../pdf-ast/src/fixtures/font-resources/clean.pdf").as_slice(),
        ),
        (
            "fontless",
            include_bytes!("../../pdf-ast/src/fixtures/font-resources/fontless.pdf").as_slice(),
        ),
    ] {
        let fs = MemoryVfs::new().fuse();
        run_fuse_future(write_fuse_file(&fs, b"/in.pdf", input, &Default::default())).unwrap();
        for command in ["pdffonts", "pdfinfo"] {
            let result = try_run_archive_command(
                command,
                &["/in.pdf".into()],
                "",
                "/",
                &Default::default(),
                &fs,
                &ExecutionBudget::default(),
            )
            .unwrap();
            if command == "pdffonts" && name == "dangling-font" {
                assert_eq!(result.exit_code, 1);
                assert!(result.stderr.contains("font resource"), "{}", result.stderr);
                assert!(result.stdout.is_empty());
            } else {
                assert_eq!(result.exit_code, 0, "{name}: {}", result.stderr);
                assert!(result.stderr.is_empty(), "{}", result.stderr);
                if command == "pdfinfo" {
                    assert!(result.stdout.contains("100 x 80 pts"), "{}", result.stdout);
                } else {
                    assert_eq!(
                        result.stdout.lines().skip(2).count(),
                        usize::from(name == "clean")
                    );
                    if name == "clean" {
                        assert!(result.stdout.contains("Helvetica"));
                        assert!(result.stdout.contains("WinAnsi"));
                    }
                }
            }
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/in.pdf", &Default::default())).unwrap(),
            input
        );
    }
}
