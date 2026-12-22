use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, ExecutionBudget, MemoryVfs, Shell, ShellLimits, ShellOptions,
    commands::archive::try_run_archive_command,
};
use std::sync::Arc;

const FIXTURES: [(&str, &[u8]); 4] = [
    (
        "shared",
        include_bytes!("../../pdf-ast/src/fixtures/shared-resources/shared.pdf"),
    ),
    (
        "category",
        include_bytes!("../../pdf-ast/src/fixtures/shared-resources/category.pdf"),
    ),
    (
        "separate",
        include_bytes!("../../pdf-ast/src/fixtures/shared-resources/separate.pdf"),
    ),
    (
        "nested",
        include_bytes!("../../pdf-ast/src/fixtures/shared-resources/nested.pdf"),
    ),
];

#[test]
fn pruning_preserves_each_pages_painted_forms() {
    for (fixture, input) in FIXTURES {
        for mode in ["yes", "auto", "no", "selection"] {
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
            let options = if mode == "selection" {
                "yes --pages . 1,2,1 --"
            } else {
                mode
            };
            let result = shell.exec(&format!("qpdf in.pdf --remove-unreferenced-resources={options} --stream-data=uncompress out.pdf")).unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{fixture}: {mode}"
            );
            let output =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                    .unwrap();
            for payload in ["1 0 0 rg 15 20 65 70 re f\n", "0 0 1 rg 95 35 55 35 re f\n"] {
                assert!(
                    output
                        .windows(payload.len())
                        .any(|bytes| bytes == payload.as_bytes()),
                    "{fixture}: {mode}: decoded payload survives"
                );
            }
            let result = shell.exec("pdftoppm -r 72 out.pdf page").unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{fixture}: {mode}: Forms must resolve"
            );
            let pages = if mode == "selection" { 3 } else { 2 };
            for page in 1..=pages {
                let ppm = run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    format!("/page-{page}.ppm").as_bytes(),
                    &Default::default(),
                ))
                .unwrap();
                let header = b"P6\n180 120\n255\n";
                assert!(ppm.starts_with(header));
                assert_eq!(ppm.len(), header.len() + 180 * 120 * 3);
                let mut colored = 0;
                for &pixel in ppm[header.len()..].as_chunks::<3>().0 {
                    if pixel == [255, 255, 255] {
                        continue;
                    }
                    assert_eq!(pixel, if page == 2 { [0, 0, 255] } else { [255, 0, 0] });
                    colored += 1;
                }
                assert_eq!(
                    colored,
                    if page == 2 { 1925 } else { 4550 },
                    "{fixture}: {mode}: page {page} retains its painted rectangle"
                );
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                input
            );
        }
    }
}

#[test]
fn refused_pruning_preserves_input_and_destination() {
    for input in [
        FIXTURES[0].1,
        include_bytes!("../../pdf-ast/src/fixtures/type3-resources/fallback.pdf").as_slice(),
    ] {
        for cancelled in [false, true] {
            let fs = MemoryVfs::new();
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
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_memory_bytes: if cancelled { 64 * 1024 * 1024 } else { 0 },
                    ..Default::default()
                },
                None,
            );
            if cancelled {
                budget.cancel_token.cancel();
            }
            let result = try_run_archive_command(
                "qpdf",
                &["in.pdf", "--remove-unreferenced-resources=yes", "out.pdf"].map(str::to_owned),
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &budget,
            )
            .unwrap();
            assert_eq!(result.exit_code, 2);
            assert!(
                result.stderr.contains(if cancelled {
                    "cancelled"
                } else {
                    "working-memory"
                }),
                "{}",
                result.stderr
            );
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                input
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                    .unwrap(),
                b"KEEP"
            );
        }
    }
}

#[test]
fn pruning_preserves_type3_glyph_resource_scopes() {
    for (fixture, input) in [
        (
            "fallback",
            include_bytes!("../../pdf-ast/src/fixtures/type3-resources/fallback.pdf").as_slice(),
        ),
        (
            "explicit",
            include_bytes!("../../pdf-ast/src/fixtures/type3-resources/explicit.pdf").as_slice(),
        ),
        (
            "collision",
            include_bytes!("../../pdf-ast/src/fixtures/type3-resources/collision.pdf").as_slice(),
        ),
    ] {
        for mode in ["yes", "no"] {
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
            let result = shell.exec("pdftoppm -r 72 in.pdf before").unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            let before = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/before-1.ppm",
                &Default::default(),
            ))
            .unwrap();
            assert!(
                before[b"P6\n120 100\n255\n".len()..].contains(&0),
                "source paints colors"
            );
            let result = shell.exec(&format!("qpdf in.pdf --remove-unreferenced-resources={mode} --stream-data=uncompress --pages . 1 -- out.pdf")).unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{fixture}: {mode}"
            );
            let output =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                    .unwrap();
            let image = [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0];
            assert!(
                output.windows(image.len()).any(|bytes| bytes == image),
                "{fixture}: {mode}: exact glyph image survives"
            );
            let glyph = b"600 0 d0 q 500 0 0 500 0 0 cm /GlyphImage Do Q\n";
            assert!(output.windows(glyph.len()).any(|bytes| bytes == glyph));
            if mode == "yes" {
                assert!(!output.windows(5).any(|bytes| bytes == b"/Drop"));
                if fixture != "fallback" {
                    assert_eq!(
                        output
                            .windows(11)
                            .filter(|bytes| *bytes == b"/GlyphImage")
                            .count(),
                        2,
                        "font-local name does not retain the page alias"
                    );
                }
            }
            let result = shell.exec("pdftoppm -r 72 out.pdf after").unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{fixture}: {mode}: glyph image resolves"
            );
            let after = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/after-1.ppm",
                &Default::default(),
            ))
            .unwrap();
            assert_eq!(after, before, "{fixture}: {mode}: glyph pixels survive");
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                input
            );
        }
    }
}
