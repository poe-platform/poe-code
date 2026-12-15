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
    let fs = MemoryVfs::new();
    let input = FIXTURES[0].1;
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
            max_memory_bytes: 0,
            ..Default::default()
        },
        None,
    );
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
        result.stderr.contains("working-memory"),
        "{}",
        result.stderr
    );
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
        input
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
        b"KEEP"
    );
}
