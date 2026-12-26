use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn assert_page_size(options: &str, expected: [f64; 2]) {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.html",
        br#"<!doctype html><html><head><meta charset="utf-8"><title>Audit Title</title></head><body><p>Alpha Beta Gamma</p></body></html>"#,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec(&format!("wkhtmltopdf {options} /input.html /output.pdf"))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{options}: {}", result.stderr);
    let pdf = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/output.pdf",
        &Default::default(),
    ))
    .unwrap();
    assert!(pdf.starts_with(b"%PDF-"));
    let pdf = String::from_utf8_lossy(&pdf);
    let boxes: Vec<_> = pdf.split("/MediaBox").skip(1).collect();
    assert!(!boxes.is_empty(), "{options}: no emitted MediaBox");
    for page in boxes {
        let values: Vec<f64> = page
            .trim_start()
            .strip_prefix('[')
            .unwrap()
            .split(']')
            .next()
            .unwrap()
            .split_whitespace()
            .map(|n| n.parse().unwrap())
            .collect();
        assert_eq!(values.len(), 4);
        assert_eq!(&values[..2], &[0., 0.]);
        // wkhtmltopdf 0.12.6 (patched Qt) emits integral points. Allow only
        // the recorded comparison's 0.75pt tolerance for subpoint rounding.
        for (actual, expected) in values[2..].iter().zip(expected) {
            assert!(
                (actual - expected).abs() <= 0.75,
                "{options}: MediaBox {values:?}, expected dimension {expected}pt"
            );
        }
    }
}

#[test]
fn a6_matches_recorded_patched_qt_media_box() {
    assert_page_size("--page-size A6", [298., 420.]);
}

#[test]
fn b10_matches_recorded_patched_qt_media_box() {
    assert_page_size("--page-size B10", [88., 125.]);
}

#[test]
fn existing_page_size_orientation_and_explicit_dimension_controls() {
    for (options, expected) in [
        ("--page-size Letter", [612., 792.]),
        ("--page-size A5", [420., 595.]),
        ("--orientation Landscape", [842., 595.]),
        ("--page-width 180pt --page-height 240pt", [180., 240.]),
    ] {
        assert_page_size(options, expected);
    }
}
