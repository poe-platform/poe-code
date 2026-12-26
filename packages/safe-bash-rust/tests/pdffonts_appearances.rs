use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn only_selected_normal_appearance_fonts_match_poppler() {
    let expected =
        include_str!("../../safe-bash-command-pdfinfo/src/fixtures/appearances/pdffonts.txt");
    for pdf in [
        include_bytes!(
            "../../safe-bash-command-pdfinfo/src/fixtures/appearances/font-annot-states.pdf"
        )
        .as_slice(),
        include_bytes!(
            "../../safe-bash-command-pdfinfo/src/fixtures/appearances/font-annot-rollover-down.pdf"
        )
        .as_slice(),
    ] {
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/a.pdf",
            pdf,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell.exec("pdffonts -f 1 -l 1 /a.pdf").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.stdout, expected);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/a.pdf", &Default::default())).unwrap(),
            pdf
        );
    }
}
