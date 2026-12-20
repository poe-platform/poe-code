use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, commands::archive::try_run_archive_command};

#[test]
fn column_spacing_groups_blocks_without_merging_recorded_poppler_lines() {
    // Poppler 24.02, Courier 12 at (20,150)/(80,150), on a 200x200 page.
    let pdf = include_bytes!("../../pdf-ast/src/fixtures/column-spacing/input.pdf");
    let narrow = include_str!("../../pdf-ast/src/fixtures/column-spacing/default.xhtml");
    let wide = include_str!("../../pdf-ast/src/fixtures/column-spacing/wide.xhtml");
    let fs = MemoryVfs::new();
    let fuse = fs.fuse();
    run_fuse_future(write_fuse_file(
        &fuse,
        b"/input.pdf",
        pdf,
        &Default::default(),
    ))
    .unwrap();
    for (flags, expected) in [
        ("", narrow),
        ("-colspacing 0.3", narrow),
        ("-colspacing 3.0", wide),
    ] {
        let mut args = vec!["-bbox-layout".to_owned()];
        args.extend(flags.split_whitespace().map(str::to_owned));
        args.extend(["/input.pdf".into(), "-".into()]);
        let budget = ExecutionBudget::default();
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
        assert_eq!(result.exit_code, 0, "{flags}: {result:?}");
        assert!(result.stderr.is_empty(), "{result:?}");
        let start = result.stdout.find("  <page ").unwrap();
        let end = result.stdout.find("  </page>\n").unwrap() + "  </page>\n".len();
        assert_eq!(&result.stdout[start..end], expected, "{flags}");
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
