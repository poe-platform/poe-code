use safe_bash_rust::commands::archive::try_run_archive_command;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs};

const PAGES: &[u8] =
    include_bytes!("../../safe-bash-command-pdftoppm/src/fixtures/separator-pages.pdf");
const ONE: &[u8] =
    include_bytes!("../../safe-bash-command-pdftoppm/src/fixtures/separator-one.pdf");

#[test]
fn pdftoppm_uses_first_separator_character_and_preserves_numbering() {
    // Recorded Poppler 24.02 ASCII filename behavior.
    for (input, flags, names) in [
        (
            PAGES,
            &["-f", "9", "-l", "10", "-sep", "__"][..],
            &["out_09.png", "out_10.png"][..],
        ),
        (
            PAGES,
            &["-f", "9", "-l", "10", "-sep", "+suffix"][..],
            &["out+09.png", "out+10.png"][..],
        ),
        (
            PAGES,
            &["-f", "9", "-l", "10", "-sep", "_"][..],
            &["out_09.png", "out_10.png"][..],
        ),
        (
            PAGES,
            &["-f", "9", "-l", "10", "-sep", ""][..],
            &["out09.png", "out10.png"][..],
        ),
        (
            PAGES,
            &["-f", "9", "-l", "10"][..],
            &["out-09.png", "out-10.png"][..],
        ),
        (
            PAGES,
            &["-f", "9", "-l", "10", "-sep", "__", "-e"][..],
            &["out_10.png"][..],
        ),
        (
            PAGES,
            &["-f", "9", "-l", "10", "-sep", "__", "-singlefile"][..],
            &["out.png"][..],
        ),
        (
            PAGES,
            &[
                "-f",
                "9",
                "-l",
                "10",
                "-sep",
                "__",
                "-singlefile",
                "-forcenum",
            ][..],
            &["out_09.png"][..],
        ),
        (
            PAGES,
            &[
                "-f",
                "9",
                "-l",
                "10",
                "-sep",
                "__",
                "-singlefile",
                "-forcenum",
                "-setpageno",
                "7",
            ][..],
            &["out_07.png"][..],
        ),
        (ONE, &["-sep", "__", "-forcenum"][..], &["out_1.png"][..]),
    ] {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            input,
            &Default::default(),
        ))
        .unwrap();
        for name in std::iter::once(&"out__09.png").chain(names) {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                format!("/{name}").as_bytes(),
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
        }
        let entries = read_fuse_directory(&fs.fuse(), b"/", &Default::default())
            .unwrap()
            .len();
        let args = ["-png", "-r", "72"]
            .iter()
            .chain(flags)
            .chain(&["in.pdf", "out"])
            .map(|s| (*s).to_owned())
            .collect::<Vec<_>>();
        let budget = ExecutionBudget::default();
        let result = try_run_archive_command(
            "pdftoppm",
            &args,
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        assert_eq!(result.exit_code, 0, "{flags:?}: {}", result.stderr);
        assert!(result.stdout.is_empty());
        assert!(result.stderr.is_empty());
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/out__09.png",
                &Default::default()
            ))
            .unwrap(),
            b"KEEP",
            "{flags:?}"
        );
        assert_eq!(
            read_fuse_directory(&fs.fuse(), b"/", &Default::default())
                .unwrap()
                .len(),
            entries,
            "{flags:?}"
        );
        for name in names {
            let png = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                format!("/{name}").as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n", "{flags:?}: {name}");
            assert_eq!(u32::from_be_bytes(png[16..20].try_into().unwrap()), 24);
            assert_eq!(u32::from_be_bytes(png[20..24].try_into().unwrap()), 16);
        }
    }
}
