use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, commands::archive::try_run_archive_command};

const INPUT: &[u8] = include_bytes!("../../safe-bash-command-pdftoppm/src/fixtures/eps-range.pdf");

#[test]
fn eps_validates_the_clamped_range_before_filtering_and_publication() {
    // Recorded Poppler 24.02 behavior: filters do not turn a multi-page range into valid EPS.
    for flags in [
        vec![],
        vec!["-f", "1", "-l", "2"],
        vec!["-l", "99"],
        vec!["-f", "1", "-l", "2", "-e"],
        vec!["-o"],
        vec!["-o", "-e"],
        vec!["-q"],
        vec!["-f", "2", "-l", "2"],
        vec!["-f", "2", "-l", "99"],
        vec!["-f", "2"],
        vec!["-f", "2", "-e"],
    ] {
        for output in ["/out.eps", "-"] {
            let fs = MemoryVfs::new();
            for (path, bytes) in [(b"/in.pdf".as_slice(), INPUT), (b"/out.eps", b"KEEP")] {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    path,
                    bytes,
                    &Default::default(),
                ))
                .unwrap();
            }
            let args = ["-eps", "-r", "72"]
                .into_iter()
                .chain(flags.iter().copied())
                .chain(["/in.pdf", output])
                .map(str::to_owned)
                .collect::<Vec<_>>();
            let budget = ExecutionBudget::new(Default::default(), None);
            let result = try_run_archive_command(
                "pdftocairo",
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &budget,
            )
            .unwrap();
            let destination =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.eps", &Default::default()))
                    .unwrap();
            if flags.starts_with(&["-f", "2"]) {
                assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
                assert_eq!(result.stderr, "");
                let bytes = if output == "-" {
                    result.stdout.as_bytes()
                } else {
                    &destination
                };
                let text = std::str::from_utf8(bytes).unwrap();
                assert!(text.contains("%%Pages: 1\n"));
                let pixels = text
                    .split("colorimage\n")
                    .nth(1)
                    .unwrap()
                    .split("\ngrestore")
                    .next()
                    .unwrap()
                    .replace('\n', "");
                assert_eq!(pixels, "0000ff".repeat(60 * 40));
            } else {
                assert_eq!(result.exit_code, 99, "{args:?}");
                assert_eq!(result.stderr, "EPS files can only contain one page.\n");
                assert_eq!(result.stdout, "");
                assert_eq!(destination, b"KEEP");
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                INPUT
            );
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}

#[test]
fn multi_page_postscript_remains_supported() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        INPUT,
        &Default::default(),
    ))
    .unwrap();
    let result = try_run_archive_command(
        "pdftocairo",
        &["-ps", "-r", "72", "/in.pdf", "-"].map(str::to_owned),
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &ExecutionBudget::new(Default::default(), None),
    )
    .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(result.stdout.contains("%%Pages: 2\n"));
    assert_eq!(result.stdout.matches("showpage\n").count(), 2);
}
