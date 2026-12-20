use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, commands::archive::try_run_archive_command};

#[test]
fn pdftoppm_rejects_conflicting_colors_before_replacing_output() {
    let input =
        include_bytes!("../../safe-bash-command-pdftoppm/src/fixtures/conflicting-colors.pdf");
    // Poppler 24.02.0 rejects both orders with exit 99 and usage on stderr.
    // Standalone monochrome succeeds; this does not assert native dither parity.
    for (flags, rejected) in [
        (vec!["-gray", "-mono"], true),
        (vec!["-mono", "-gray"], true),
        (vec![], false),
        (vec!["-gray"], false),
        (vec!["-mono"], false),
        (vec!["-gray", "-gray"], false),
        (vec!["-mono", "-mono"], false),
    ] {
        let fs = MemoryVfs::new().fuse();
        for (path, bytes) in [
            (b"/input.pdf".as_slice(), input.as_slice()),
            (b"/page.png", b"KEEP".as_slice()),
        ] {
            run_fuse_future(write_fuse_file(&fs, path, bytes, &Default::default())).unwrap();
        }
        let args = ["-png", "-r", "72", "-singlefile"]
            .into_iter()
            .chain(flags.iter().copied())
            .chain(["/input.pdf", "/page"])
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let budget = ExecutionBudget::default();
        let result = try_run_archive_command(
            "pdftoppm",
            &args,
            "",
            "/",
            &Default::default(),
            &fs,
            &budget,
        )
        .unwrap();
        assert_eq!(
            result.exit_code,
            if rejected { 99 } else { 0 },
            "{flags:?}: {}",
            result.stderr
        );
        assert!(result.stdout.is_empty());
        assert_eq!(
            result.stderr,
            if rejected {
                "Usage: pdftoppm [options] [PDF-file [PPM-root]]\n"
            } else {
                ""
            }
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/input.pdf", &Default::default())).unwrap(),
            input
        );
        let output =
            run_fuse_future(read_fuse_file(&fs, b"/page.png", &Default::default())).unwrap();
        if rejected {
            assert_eq!(output, b"KEEP");
        } else {
            assert_eq!(&output[..8], b"\x89PNG\r\n\x1a\n");
        }
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
