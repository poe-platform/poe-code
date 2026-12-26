use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn content(html: &str, flags: &str) -> String {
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
    String::from_utf8(stream).unwrap()
}

fn text_colors(html: &str, flags: &str) -> Vec<(String, [f64; 3])> {
    let stream = content(html, flags);
    let mut color = [0.; 3];
    let mut words = Vec::new();
    for line in stream.lines() {
        if let Some(rgb) = line.strip_suffix(" rg") {
            let values: Vec<f64> = rgb.split_whitespace().map(|v| v.parse().unwrap()).collect();
            color = values.try_into().unwrap();
        }
        if let Some(text) = line.strip_prefix('(').and_then(|s| s.strip_suffix(") Tj")) {
            words.extend(text.split_whitespace().map(|s| (s.to_owned(), color)));
        }
    }
    words
}

#[test]
fn nested_colors_inherit_override_and_restore_across_blocks() {
    assert_eq!(
        text_colors(
            r##"<body style="color:#f00"><h1>Heading</h1><p>Parent <span style="color:BLUE">Child <em>Nested</em><span style="color:inherit">Inherited</span></span> Restored <span style="color:garbage">Invalid</span></p><p style="color:#000">Black</p><p>Red</p></body><p>Plain</p>"##,
            ""
        ),
        vec![
            ("Heading".into(), [1., 0., 0.]),
            ("Parent".into(), [1., 0., 0.]),
            ("Child".into(), [0., 0., 1.]),
            ("NestedInherited".into(), [0., 0., 1.]),
            ("Restored".into(), [1., 0., 0.]),
            ("Invalid".into(), [1., 0., 0.]),
            ("Black".into(), [0.; 3]),
            ("Red".into(), [1., 0., 0.]),
            ("Plain".into(), [0.12; 3]),
        ]
    );
}

#[test]
fn grayscale_applies_to_explicit_colors() {
    assert_eq!(
        text_colors(
            r##"<p><span style="color:red">Red</span> <span style="color:blue">Blue</span> Plain</p>"##,
            "--grayscale"
        ),
        vec![
            ("Red".into(), [0.299; 3]),
            ("Blue".into(), [0.114; 3]),
            ("Plain".into(), [0.12; 3]),
        ]
    );
}

#[test]
fn color_changes_preserve_whitespace_and_line_positions() {
    let styled = r##"<p><br><span style="color:red">Re</span><span style="color:blue">d</span>   <span style="color:red">Blue
      green green green</span><br><br>Plain</p>"##;
    let plain = "<p><br>Red   Blue\n  green green green<br><br>Plain</p>";
    let flags = "--page-width 40mm";
    assert_eq!(
        text_colors(styled, flags),
        vec![
            ("Re".into(), [1., 0., 0.]),
            ("d".into(), [0., 0., 1.]),
            ("Blue".into(), [1., 0., 0.]),
            ("green".into(), [1., 0., 0.]),
            ("green".into(), [1., 0., 0.]),
            ("green".into(), [1., 0., 0.]),
            ("Plain".into(), [0.12; 3]),
        ]
    );
    let styled = content(styled, flags);
    let plain = content(plain, flags);
    let positions = |stream: &str| {
        stream
            .lines()
            .filter(|s| s.ends_with(" Tm"))
            .map(str::to_owned)
            .collect::<Vec<_>>()
    };
    let text = |stream: &str| {
        stream
            .lines()
            .filter_map(|s| s.strip_prefix('(')?.strip_suffix(") Tj"))
            .collect::<String>()
    };
    assert_eq!(positions(&styled), positions(&plain));
    assert!(positions(&styled).len() >= 5, "{styled}");
    assert_eq!(text(&styled), text(&plain));
    assert_eq!(text(&styled), "Red BluegreengreengreenPlain");
}

#[test]
fn inline_colors_preserve_recorded_red_and_blue_and_plain_neighbors() {
    // Original wkhtmltopdf 0.12.6 (patched Qt), inspected with MuPDF 1.28.6:
    // Red glyph RGB = [1, 0, 0], Blue = [0, 0, 1]. Keep this renderer's
    // existing unstyled dark gray; no native reference executable is needed.
    assert_eq!(
        text_colors(
            r##"<!doctype html><html><head><meta charset="utf-8"><title>Audit Title</title></head><body><p>Before <span style="color:#ff0000">Red</span> between <span style="color:#0000ff">Blue</span> after</p></body></html>"##,
            ""
        ),
        vec![
            ("Before".into(), [0.12; 3]),
            ("Red".into(), [1., 0., 0.]),
            ("between".into(), [0.12; 3]),
            ("Blue".into(), [0., 0., 1.]),
            ("after".into(), [0.12; 3]),
        ]
    );
}

#[test]
fn styled_output_keeps_limits_and_cancellation_before_publication() {
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::archive::try_run_archive_command,
    };
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(), b"/input.html", br##"<p><span style="color:#ff0000;font-size:12px">Red</span> <span style="color:#0000ff;font-size:24px">Blue</span></p>"##,
        &Default::default(),
    )).unwrap();
    for cancelled in [false, true] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/output.pdf",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_output_bytes: if cancelled { usize::MAX } else { 8 },
                ..Default::default()
            },
            None,
        );
        if cancelled {
            budget.cancel_token.cancel();
        }
        let result = try_run_archive_command(
            "wkhtmltopdf",
            &["/input.html".into(), "/output.pdf".into()],
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        assert_ne!(result.exit_code, 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/output.pdf",
                &Default::default()
            ))
            .unwrap(),
            b"KEEP"
        );
    }
}
