use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, commands::archive::try_run_archive_command};

#[test]
fn last_page_ranges_match_recorded_poppler_output() {
    // Poppler 24.02.0, using the same three-page Helvetica fixture as TypeScript.
    let first = "PAGE ONE ALPHA\n\nONE LOWER\n\n\x0c";
    let second = "PAGE TWO BETA\n\nTWO LOWER\n\n\x0c";
    let third = "PAGE THREE GAMMA\n\nTHREE LOWER\n\n\x0c";
    let fs = MemoryVfs::new();
    let fuse = fs.fuse();
    run_fuse_future(write_fuse_file(
        &fuse,
        b"/input.pdf",
        include_bytes!("../../safe-bash-command-pdftotext/src/fixtures/last-page.pdf"),
        &Default::default(),
    ))
    .unwrap();
    for (flags, exit_code, expected) in [
        ("-f 2 -l -5", 0, format!("{second}{third}")),
        ("-f 2 -l -1", 0, format!("{second}{third}")),
        ("-f 2 -l -10", 0, format!("{second}{third}")),
        ("-f 2", 0, format!("{second}{third}")),
        ("-f 1 -l 0", 0, format!("{first}{second}{third}")),
        ("", 0, format!("{first}{second}{third}")),
        ("-f 2 -l 2", 0, second.to_owned()),
        ("-x abc", 99, String::new()),
        ("-W NaN", 99, String::new()),
    ] {
        let mut args: Vec<String> = flags.split_whitespace().map(str::to_owned).collect();
        args.extend(["/input.pdf".into(), "-".into()]);
        let result = try_run_archive_command(
            "pdftotext",
            &args,
            "",
            "/",
            &Default::default(),
            &fuse,
            &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(result.exit_code, exit_code, "{flags}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{flags}");
        assert_eq!(!result.stderr.is_empty(), exit_code != 0, "{flags}");
    }
}
