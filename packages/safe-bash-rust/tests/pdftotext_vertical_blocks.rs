use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, commands::archive::try_run_archive_command};

#[test]
fn vertical_block_reports_match_recorded_poppler_geometry_and_flows() {
    let cases: &[(&[u8], &str, &str)] = &[
        (
            include_bytes!("../../pdf-ast/src/fixtures/vertical-blocks/case.pdf"),
            "-bbox-layout",
            include_str!("../../pdf-ast/src/fixtures/vertical-blocks/case.xhtml"),
        ),
        (
            include_bytes!("../../pdf-ast/src/fixtures/vertical-blocks/neighbor.pdf"),
            "-bbox-layout",
            include_str!("../../pdf-ast/src/fixtures/vertical-blocks/neighbor.xhtml"),
        ),
        (
            include_bytes!("../../pdf-ast/src/fixtures/pdfjs-ArabicCIDTrueType.pdf"),
            "-bbox-layout",
            include_str!("../../pdf-ast/src/fixtures/vertical-blocks/arabic.xhtml"),
        ),
        (
            include_bytes!("../../pdf-ast/src/fixtures/pdfjs-ArabicCIDTrueType.pdf"),
            "-tsv",
            include_str!("../../pdf-ast/src/fixtures/vertical-blocks/arabic.tsv"),
        ),
    ];
    for (pdf, flag, expected) in cases {
        let fs = MemoryVfs::new();
        let fuse = fs.fuse();
        run_fuse_future(write_fuse_file(
            &fuse,
            b"/input.pdf",
            pdf,
            &Default::default(),
        ))
        .unwrap();
        let budget = ExecutionBudget::default();
        let result = try_run_archive_command(
            "pdftotext",
            &[(*flag).into(), "/input.pdf".into(), "-".into()],
            "",
            "/",
            &Default::default(),
            &fuse,
            &budget,
        )
        .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(result.stderr.is_empty(), "{result:?}");
        let output = if *flag == "-bbox-layout" {
            let start = result.stdout.find("  <page ").unwrap();
            let end = result.stdout.find("  </page>\n").unwrap() + "  </page>\n".len();
            &result.stdout[start..end]
        } else {
            &result.stdout
        };
        assert_eq!(output, *expected, "{flag}");
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
