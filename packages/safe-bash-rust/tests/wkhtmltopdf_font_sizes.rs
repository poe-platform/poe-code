use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn text_runs(html: &str, flags: &str) -> Vec<(String, f64, f64)> {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.html",
        html.as_bytes(),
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
        .exec(&format!("wkhtmltopdf {flags} /input.html /output.pdf"))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let pdf = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/output.pdf",
        &Default::default(),
    ))
    .unwrap();
    let start = pdf.windows(7).position(|b| b == b"stream\n").unwrap() + 7;
    let (stream, _) = safe_bash_rust::commands::codecs::inflate_raw(&pdf[start + 2..]).unwrap();
    let stream = String::from_utf8(stream).unwrap();
    let (mut size, mut y) = (0., 0.);
    let mut runs = Vec::new();
    for line in stream.lines() {
        if let Some(font) = line.strip_suffix(" Tf") {
            size = font.split_whitespace().nth(1).unwrap().parse().unwrap();
        }
        if let Some(matrix) = line.strip_suffix(" Tm") {
            y = matrix.split_whitespace().last().unwrap().parse().unwrap();
        }
        if let Some(text) = line.strip_prefix('(').and_then(|s| s.strip_suffix(") Tj")) {
            runs.extend(
                text.split_whitespace()
                    .map(|word| (word.to_owned(), size, y)),
            );
        }
    }
    runs
}

#[test]
fn inline_sizes_keep_recorded_two_to_one_ratio_and_plain_neighbors() {
    // Original wkhtmltopdf 0.12.6 (patched Qt), read by MuPDF 1.28.6:
    // Small = 7.2020087242126465, Large = 14.404017448425293 points.
    // Compare the 2:1 ratio, excluding Qt DPI and smart-shrink scaling.
    let runs = text_runs(
        r#"<!doctype html><html><head><meta charset="utf-8"><title>Audit Title</title></head><body><p>Before <span style="font-size:12px">Small</span> <span style="font-size:24px">Large</span> After</p></body></html>"#,
        "",
    );
    assert_eq!(
        runs.iter().map(|r| r.0.as_str()).collect::<Vec<_>>(),
        ["Before", "Small", "Large", "After"]
    );
    assert_eq!(runs[2].1 / runs[1].1, 2.);
    assert_eq!((runs[0].1, runs[3].1), (11., 11.));
    assert!(runs.iter().all(|r| r.2 == runs[0].2), "{runs:?}");
}

#[test]
fn sizes_inherit_override_and_restore_without_losing_colors() {
    let runs = text_runs(
        r#"<body style="font-size:12px"><p>Parent <span style="color:red; FONT-SIZE:24PX">Large <em>Nested</em> <span style="font-size:inherit">Inherited</span></span> Restored <span style="font-size:bad; font-size:-4px; font-size:NaNpx; font-size:1e309px">Invalid</span> <span style="font-size:20px; font-size:12pt">Points</span></p></body><p>Plain</p>"#,
        "",
    );
    assert_eq!(
        runs.into_iter()
            .map(|(text, size, _)| (text, size))
            .collect::<Vec<_>>(),
        [
            ("Parent".into(), 9.),
            ("Large".into(), 18.),
            ("Nested".into(), 18.),
            ("Inherited".into(), 18.),
            ("Restored".into(), 9.),
            ("Invalid".into(), 9.),
            ("Points".into(), 12.),
            ("Plain".into(), 11.),
        ]
    );
}

#[test]
fn font_sizes_affect_wrapping_and_line_spacing() {
    let flags = "--page-width 60mm";
    let plain = text_runs("<p>Alpha Beta Gamma Delta</p>", flags);
    assert_eq!(plain[0].2, plain[1].2);
    let large = text_runs(
        r#"<p><span style="font-size:48px">Alpha Beta</span> Gamma Delta</p>"#,
        flags,
    );
    assert_ne!(large[0].2, large[1].2, "{large:?}");
    assert!(large[0].2 - large[1].2 >= 36., "{large:?}");
    assert_eq!(
        large.iter().map(|r| r.0.as_str()).collect::<Vec<_>>(),
        ["Alpha", "Beta", "Gamma", "Delta"]
    );
}

#[test]
fn size_boundaries_inside_words_preserve_text_and_whitespace() {
    let runs = text_runs(
        r#"<p><span style="font-size:12px">Sm</span><span style="font-size:24px">all</span>   <span style="font-size:12px">Next</span><br>Plain</p>"#,
        "",
    );
    assert_eq!(
        runs.iter().map(|r| (r.0.as_str(), r.1)).collect::<Vec<_>>(),
        [("Sm", 9.), ("all", 18.), ("Next", 9.), ("Plain", 11.)]
    );
    assert_eq!(runs[0].2, runs[1].2);
    assert!(runs[3].2 < runs[2].2);
}
