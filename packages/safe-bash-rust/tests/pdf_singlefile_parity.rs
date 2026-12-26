use safe_bash_rust::commands::archive::try_run_archive_command;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs};

const INPUT: &[u8] =
    include_bytes!("../../safe-bash-command-pdftoppm/src/fixtures/singlefile-parity.pdf");

#[test]
fn singlefile_parity_preserves_command_distinction_and_existing_outputs() {
    // Explicit wider ranges: Cairo selects the first matching page.
    for command in ["pdftoppm", "pdftocairo"] {
        for (flags, ppm, cairo) in [
            ("-f 1 -l 3 -e -singlefile", &[][..], &[2][..]),
            ("-f 2 -l 3 -o -singlefile", &[][..], &[3][..]),
            ("-f 2 -l 3 -e -singlefile", &[2][..], &[2][..]),
            ("-f 1 -l 3 -o -singlefile", &[1][..], &[1][..]),
            ("-f 2 -l 3", &[2, 3][..], &[2, 3][..]),
            ("-f 1 -l 3 -o", &[1, 3][..], &[1, 3][..]),
            ("-f 1 -l 3 -e", &[2][..], &[2][..]),
            ("-f 2 -e -singlefile", &[2][..], &[2][..]),
            ("-f 1 -o -singlefile", &[1][..], &[1][..]),
        ] {
            let fs = MemoryVfs::new();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/in.pdf",
                INPUT,
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/out.png",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let initial_entries =
                read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap();
            let args = format!("-png -r 72 {flags} in.pdf out")
                .split_whitespace()
                .map(str::to_owned)
                .collect::<Vec<_>>();
            let budget = ExecutionBudget::default();
            let result = try_run_archive_command(
                command,
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &budget,
            )
            .unwrap();
            assert_eq!(result.exit_code, 0, "{command} {flags}: {}", result.stderr);
            assert!(result.stdout.is_empty());
            assert!(result.stderr.is_empty());
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                INPUT
            );
            let pages = if command == "pdftocairo" { cairo } else { ppm };
            let single = flags.contains("-singlefile");
            if pages.is_empty() || !single {
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default()))
                        .unwrap(),
                    b"KEEP"
                );
            }
            assert_eq!(
                read_fuse_directory(&fs.fuse(), b"/", &Default::default())
                    .unwrap()
                    .len(),
                initial_entries.len() + if single { 0 } else { pages.len() }
            );
            for page in pages {
                let name = if single {
                    "/out.png".to_owned()
                } else {
                    format!("/out-{page}.png")
                };
                let png = run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    name.as_bytes(),
                    &Default::default(),
                ))
                .unwrap();
                assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
                let dimensions = (
                    u32::from_be_bytes(png[16..20].try_into().unwrap()),
                    u32::from_be_bytes(png[20..24].try_into().unwrap()),
                );
                assert_eq!(dimensions, [(80, 50), (60, 90), (100, 40)][page - 1]);
            }
        }
    }
}

#[test]
fn singlefile_parity_keeps_forced_page_numbers_and_empty_stdout() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        INPUT,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/out_7.png",
        b"KEEP",
        &Default::default(),
    ))
    .unwrap();
    let initial_entries = read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap();
    for (parity, output) in [("-o", "out"), ("-o", "-"), ("-e", "out")] {
        let args = format!("-png -r 72 -f 2 -l 3 -singlefile -forcenum -setpageno 7 -sep _ {parity} in.pdf {output}").split_whitespace().map(str::to_owned).collect::<Vec<_>>();
        let result = try_run_archive_command(
            "pdftoppm",
            &args,
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(result.stdout.is_empty());
        let bytes = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/out_7.png",
            &Default::default(),
        ))
        .unwrap();
        if parity == "-o" {
            assert_eq!(bytes, b"KEEP");
        } else {
            assert_eq!(u32::from_be_bytes(bytes[16..20].try_into().unwrap()), 60);
        }
        assert_eq!(
            read_fuse_directory(&fs.fuse(), b"/", &Default::default())
                .unwrap()
                .len(),
            initial_entries.len()
        );
    }
}

#[test]
fn excluded_single_page_range_fails_without_writes() {
    for command in ["pdftoppm", "pdftocairo"] {
        for flags in [
            "-singlefile -e -f 1",
            "-singlefile -o -f 2",
            "-singlefile -e -f 1 -l 0",
            "-singlefile -o -f 2 -l -1",
            "-singlefile -o -f 2 -l 2",
            "-e -f 3",
        ] {
            for output in ["out", "-"] {
                let fs = MemoryVfs::new();
                for (path, bytes) in [
                    (b"/in.pdf".as_slice(), INPUT),
                    (b"/out.png", b"KEEP".as_slice()),
                ] {
                    run_fuse_future(write_fuse_file(
                        &fs.fuse(),
                        path,
                        bytes,
                        &Default::default(),
                    ))
                    .unwrap();
                }
                let initial_entries =
                    read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap();
                let args = format!("-png -r 72 {flags} in.pdf {output}")
                    .split_whitespace()
                    .map(str::to_owned)
                    .collect::<Vec<_>>();
                let budget = ExecutionBudget::default();
                let result = try_run_archive_command(
                    command,
                    &args,
                    "",
                    "/",
                    &Default::default(),
                    &fs.fuse(),
                    &budget,
                )
                .unwrap();
                assert_eq!(result.exit_code, 99, "{command} {flags} {output}: {}", result.stderr);
                assert_eq!(
                    result.stderr,
                    "Invalid even/odd page selection, no pages match criteria.\n"
                );
                assert!(result.stdout.is_empty());
                assert_eq!(budget.alloc_guard.current_bytes(), 0);
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default()))
                        .unwrap(),
                    b"KEEP"
                );
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                        .unwrap(),
                    INPUT
                );
                assert_eq!(
                    read_fuse_directory(&fs.fuse(), b"/", &Default::default())
                        .unwrap()
                        .len(),
                    initial_entries.len()
                );
            }
        }
    }
}
