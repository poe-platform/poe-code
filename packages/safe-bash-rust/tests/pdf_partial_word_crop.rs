use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};

const INPUT: &[u8] =
    include_bytes!("../../safe-bash-command-pdftotext/src/fixtures/partial-word-crop.pdf");

fn extract(page: usize, flags: &str) -> String {
    let fs = MemoryVfs::new();
    let fuse = fs.fuse();
    run_fuse_future(write_fuse_file(
        &fuse,
        b"/input.pdf",
        INPUT,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fuse,
        b"/out.txt",
        b"KEEP",
        &Default::default(),
    ))
    .unwrap();
    let entries = read_fuse_directory(&fuse, b"/", &Default::default()).unwrap();
    let budget = ExecutionBudget::new(ShellLimits::default(), None);
    let mut args: Vec<String> = vec!["-f".into(), page.to_string(), "-l".into(), page.to_string()];
    args.extend(flags.split_whitespace().map(str::to_owned));
    args.extend(["/input.pdf".into(), "/out.txt".into()]);
    let result = try_run_archive_command(
        "pdftotext",
        &args,
        "",
        "/",
        &Default::default(),
        &fuse,
        &budget,
    )
    .unwrap();
    assert_eq!(result.exit_code, 0, "{flags}: {}", result.stderr);
    assert!(result.stdout.is_empty());
    assert!(result.stderr.is_empty() || result.stderr == "no word list\n");
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fuse, b"/input.pdf", &Default::default())).unwrap(),
        INPUT
    );
    assert_eq!(
        read_fuse_directory(&fuse, b"/", &Default::default()).unwrap(),
        entries
    );
    String::from_utf8(
        run_fuse_future(read_fuse_file(&fuse, b"/out.txt", &Default::default())).unwrap(),
    )
    .unwrap()
}

#[test]
fn ordinary_crops_select_partial_words_at_recorded_poppler_boundaries() {
    // Poppler 24.02.0; the fixture uses 20 pt Courier with 12 pt advances.
    for (page, flags, text) in [
        (1, "-x 76 -W 200 -H 200", "CDEFGHIJ"),
        (1, "-W 88 -H 200", "ABCDE"),
        (1, "-x 76 -W 48 -H 200", "CDEFGH"),
        (1, "-W 75 -H 200", "ABC"),
        (1, "-r 144 -x 152 -W 96 -H 400", "CDEFGH"),
        (2, "-x 76 -W 48 -H 200", "CDEFGH"),
        (1, "", "ABCDEFGHIJ"),
        (2, "", "ABCDEFGHIJ"),
        (1, "-x 200 -W 50 -H 200", ""),
        (1, "-W 300 -y 90 -H 1", ""),
    ] {
        let expected = if text.is_empty() {
            "\x0c".into()
        } else {
            format!("{text}\n\n\x0c")
        };
        assert_eq!(extract(page, flags), expected, "page {page}, {flags}");
    }
}

#[test]
fn spatial_crops_keep_whole_word_selection() {
    for mode in ["-bbox", "-bbox-layout", "-tsv"] {
        assert!(extract(1, &format!("{mode} -x 76 -W 48 -H 200")).contains("ABCDEFGHIJ"));
        assert!(!extract(1, &format!("{mode} -W 88 -H 200")).contains("ABCDEFGHIJ"));
    }
}

#[test]
fn ordinary_output_modes_crop_characters() {
    for (flags, expected) in [
        ("-raw -x 76 -W 48 -H 200", "CDEFGH\x0c"),
        ("-layout -x 76 -W 48 -H 200", "CDEFGH\n\x0c"),
        ("-cropbox -x 76 -W 48 -H 200", "CDEFGH\n\n\x0c"),
        ("-x 400 -W 200 -H 200", "\x0c"),
    ] {
        assert_eq!(extract(1, flags), expected, "{flags}");
    }
}
