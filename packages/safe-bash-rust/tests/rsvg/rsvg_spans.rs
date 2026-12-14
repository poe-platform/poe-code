use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn convert(svg: &str, format: &str) -> Vec<u8> {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        svg.as_bytes(),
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
    let r = shell
        .exec(&format!("rsvg-convert -f {format} in.svg -o output"))
        .unwrap();
    assert_eq!((r.exit_code, r.stderr.as_str()), (0, ""));
    run_fuse_future(read_fuse_file(&fs.fuse(), b"/output", &Default::default())).unwrap()
}
fn same(actual: &str, expected: &str) {
    let wrap = |s: &str| {
        format!(r#"<svg width="320" height="100" font-family="monospace" font-size="20">{s}</svg>"#)
    };
    let pixels = |s: &str| {
        terminal_png_rust::png::decode(&convert(&wrap(s), "png"), 1024 * 1024)
            .unwrap()
            .pixels
    };
    let a = pixels(actual);
    let b = pixels(expected);
    assert_eq!(a.iter().zip(&b).position(|(a, b)| a != b), None);
}
#[test]
fn positioned_lines_and_nested_font_styles_restore_the_following_run() {
    same(
        r#"<text x="10" y="25">One<tspan x="10" y="55" font-weight="bold">Two<tspan font-style="italic">!</tspan></tspan><tspan x="10" y="85">Three</tspan></text>"#,
        r#"<text x="10" y="25">One</text><text x="10" y="55" font-weight="bold">Two</text><text x="46" y="55" font-weight="bold" font-style="italic">!</text><text x="10" y="85">Three</text>"#,
    );
}
#[test]
fn anchors_span_style_runs_and_new_absolute_positions_start_chunks() {
    for (anchor, x) in [("middle", 76), ("end", 52)] {
        same(
            &format!(
                r#"<text x="100" y="30" text-anchor="{anchor}">A<tspan fill="red">B</tspan>CD<tspan x="100" y="70">ABCD</tspan></text>"#
            ),
            &format!(
                r#"<text x="{x}" y="30">A</text><text x="{}" y="30" fill="red">B</text><text x="{}" y="30">CD</text><text x="{x}" y="70">ABCD</text>"#,
                x + 12,
                x + 24
            ),
        );
    }
}
#[test]
fn relative_offsets_and_ancestor_position_lists_follow_addressable_characters() {
    same(
        r#"<text x="10 40 70 100" y="30">A<tspan x="50" dy="10">BC</tspan>D</text>"#,
        r#"<text x="10" y="30">A</text><text x="50" y="40">B</text><text x="70" y="40">C</text><text x="100" y="40">D</text>"#,
    );
    same(
        r#"<text x="10" y="50">A<tspan font-size="50%" dx="6" dy="-10">B</tspan><tspan dy="10">C</tspan></text>"#,
        r#"<text x="10" y="50">A</text><text x="28" y="40" font-size="10">B</text><text x="34" y="50">C</text>"#,
    );
}
#[test]
fn whitespace_collapses_across_spans_and_xml_space_preserves_exact_spacing() {
    same(
        r#"<g xml:space="preserve"><text x="10" y="30"> A<tspan>  B </tspan>C </text></g>"#,
        r#"<text x="22" y="30">A</text><text x="58" y="30">B</text><text x="82" y="30">C</text>"#,
    );
    same(
        r#"<text x="10" y="30" xml:space="preserve"> A<tspan>  B </tspan>C </text>"#,
        r#"<text x="22" y="30">A</text><text x="58" y="30">B</text><text x="82" y="30">C</text>"#,
    );
    same(
        "<text x=\"10\" y=\"30\">  A <tspan>  B </tspan> C  </text>",
        r#"<text x="10" y="30">A B C</text>"#,
    );
    same(
        r#"<text x="10" y="30" xml:space="preserve"> A<tspan>  B </tspan>C </text>"#,
        r#"<text x="10" y="30" xml:space="preserve"> A  B C </text>"#,
    );
}
#[test]
fn hidden_spans_keep_advances_and_explicit_visible_children_paint() {
    same(
        r#"<text x="10" y="30" visibility="hidden">A<tspan visibility="visible">B</tspan>C</text>"#,
        r#"<text x="22" y="30">B</text>"#,
    );
    same(
        r#"<text x="10" y="30">A<tspan display="none">B</tspan>C</text>"#,
        r#"<text x="10" y="30">AC</text>"#,
    );
}
#[test]
fn captured_multiline_spreadsheet_print_page_keeps_both_lines() {
    let svg = include_str!("../fixtures/spreadsheet-print-multiline.svg");
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/page.pdf",
        &convert(svg, "pdf"),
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
    let r = shell.exec("pdftotext page.pdf -").unwrap();
    assert_eq!(r.exit_code, 0, "{}", r.stderr);
    assert!(r.stdout.contains("First"), "{}", r.stdout);
    assert!(r.stdout.contains("Second"), "{}", r.stdout);
}

#[test]
fn original_resvg_span_positions_and_whitespace_match_flat_reference_text() {
    for (source, replacement) in [
        (
            include_str!("../fixtures/resvg-text-spans/nested-whitespaces.svg"),
            r#"<text x="32" y="100">Text</text>"#,
        ),
        (
            include_str!("../fixtures/resvg-text-spans/only-with-y.svg"),
            r#"<text x="33" y="100">Text</text>"#,
        ),
        (
            include_str!("../fixtures/resvg-text-spans/multiple-coordinates.svg"),
            r#"<text x="33" y="100">T</text><text x="71.4" y="50">e</text><text x="109.8" y="120">xt</text>"#,
        ),
        (
            include_str!("../fixtures/resvg-text-spans/pseudo-multi-line.svg"),
            r#"<text x="40" y="60">Line 1</text><text x="40" y="100">Line 2</text><text x="40" y="140">Line 3</text>"#,
        ),
        (
            include_str!("../fixtures/resvg-text-spans/with-dy.svg"),
            r#"<text x="37" y="100">Text</text><text x="133" y="123">Text</text>"#,
        ),
    ] {
        let source = source.replace("Noto Sans", "monospace");
        let start = source.find("<text ").unwrap();
        let end = source.find("</text>").unwrap() + 7;
        let expected = format!("{}{replacement}{}", &source[..start], &source[end..]);
        let pixels = |s: &str| {
            terminal_png_rust::png::decode(&convert(s, "png"), 1024 * 1024)
                .unwrap()
                .pixels
        };
        assert_eq!(
            pixels(&source)
                .iter()
                .zip(pixels(&expected))
                .position(|(a, b)| *a != b),
            None,
            "{source}"
        );
    }
}

#[test]
fn unsupported_span_effects_and_excessive_lists_preserve_the_destination() {
    let fs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for attributes in [
        "transform=\"rotate(30)\"",
        "opacity=\"0.5\"",
        "rotate=\"30\"",
        "x=\"NaN\"",
        "dx=\"1e308 1e308\"",
    ] {
        run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.svg", format!(r#"<svg width="100" height="100"><text><tspan {attributes}>Text</tspan></text></svg>"#).as_bytes(), &Default::default())).unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/output",
            b"existing",
            &Default::default(),
        ))
        .unwrap();
        let r = shell.exec("rsvg-convert -f pdf in.svg -o output").unwrap();
        assert_ne!(r.exit_code, 0, "{attributes}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/output", &Default::default())).unwrap(),
            b"existing"
        );
    }
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        format!(
            r#"<svg width="100" height="100"><text x="{}">Text</text></svg>"#,
            "1 ".repeat(2000)
        )
        .as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_memory_bytes: 8192,
        ..Default::default()
    });
    let r = shell.exec("rsvg-convert -f pdf in.svg -o output").unwrap();
    assert_ne!(r.exit_code, 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/output", &Default::default())).unwrap(),
        b"existing"
    );
}

#[test]
fn empty_overflow_mask_groups_do_not_block_other_paint() {
    same(
        r##"<g mask="url(#overflow)"/><text x="10" y="30">Text</text>"##,
        r#"<text x="10" y="30">Text</text>"#,
    );
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        br##"<svg width="100" height="100"><g mask="url(#overflow)"><text>Text</text></g></svg>"##,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/output",
        b"existing",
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
    let r = shell.exec("rsvg-convert -f pdf in.svg -o output").unwrap();
    assert_ne!(r.exit_code, 0);
    assert!(r.stderr.contains("Missing SVG effect definition"));
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/output", &Default::default())).unwrap(),
        b"existing"
    );
}
