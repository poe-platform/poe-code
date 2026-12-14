use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn annotation_resource_names_keep_their_category_and_scope() {
    let fixtures: [(&str, &[u8]); 5] = [
        (
            "font",
            include_bytes!("../../pdf-ast/src/fixtures/annotation-resources/font-collision.pdf"),
        ),
        (
            "xobject",
            include_bytes!("../../pdf-ast/src/fixtures/annotation-resources/xobject-collision.pdf"),
        ),
        (
            "both",
            include_bytes!("../../pdf-ast/src/fixtures/annotation-resources/both-collision.pdf"),
        ),
        (
            "neither",
            include_bytes!("../../pdf-ast/src/fixtures/annotation-resources/no-collision.pdf"),
        ),
        (
            "alias",
            include_bytes!("../../pdf-ast/src/fixtures/annotation-resources/alias-collision.pdf"),
        ),
    ];
    for (name, input) in fixtures {
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            input,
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
        for command in [
            "pdftoppm -r 72 -png -singlefile in.pdf before",
            "qpdf in.pdf --flatten-annotations=all out.pdf",
            "pdftoppm -r 72 -png -singlefile out.pdf after",
        ] {
            let result = shell.exec(command).unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{name}: {command}"
            );
        }
        let before = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/before.png",
            &Default::default(),
        ))
        .unwrap();
        let after = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/after.png",
            &Default::default(),
        ))
        .unwrap();
        assert!(
            before == after,
            "{name}: all original pixels survive flattening"
        );
        let report = shell.exec("qpdf out.pdf --json --json-key=qpdf").unwrap();
        assert_eq!(report.exit_code, 0, "{}", report.stderr);
        assert!(!report.stdout.contains("/Annots"));
        let text = shell.exec("pdftotext out.pdf -").unwrap();
        assert_eq!(text.exit_code, 0, "{}", text.stderr);
        assert!(
            text.stdout.contains("PAGE") && text.stdout.contains("AP"),
            "{name}: {}",
            text.stdout
        );
        if name == "alias" {
            assert!(text.stdout.contains("Alias"));
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
    }
}

#[test]
fn flattened_forms_release_budgets_and_preserve_failed_outputs() {
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::archive::try_run_archive_command,
    };
    let fs = MemoryVfs::new();
    let input =
        include_bytes!("../../pdf-ast/src/fixtures/annotation-resources/alias-collision.pdf");
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        input,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/out.pdf",
        b"existing",
        &Default::default(),
    ))
    .unwrap();
    let args = ["in.pdf", "--flatten-annotations=all", "out.pdf"].map(str::to_owned);
    for (memory, output, cancelled) in [
        (1024, 16 * 1024 * 1024, false),
        (16 * 1024 * 1024, 1024, false),
        (16 * 1024 * 1024, 16 * 1024 * 1024, true),
    ] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: memory,
                max_output_bytes: output,
                ..Default::default()
            },
            None,
        );
        if cancelled {
            budget.cancel_token.cancel();
        }
        let result = try_run_archive_command(
            "qpdf",
            &args,
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        assert_ne!(result.exit_code, 0);
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"existing"
        );
    }
    let budget = ExecutionBudget::new(ShellLimits::default(), None);
    let result = try_run_archive_command(
        "qpdf",
        &args,
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &budget,
    )
    .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
}
