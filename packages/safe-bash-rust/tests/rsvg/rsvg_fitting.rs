use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn render(body: &str) -> Vec<[u8; 4]> {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        format!(
            r#"<svg width="300" height="100" font-family="monospace" font-size="20">{body}</svg>"#
        )
        .as_bytes(),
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
    let r = shell.exec("rsvg-convert -f png in.svg -o out.png").unwrap();
    assert_eq!((r.exit_code, r.stderr.as_str()), (0, ""));
    terminal_png_rust::png::decode(
        &run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
        1024 * 1024,
    )
    .unwrap()
    .pixels
}
fn same(actual: &str, expected: &str) {
    assert_eq!(
        render(actual)
            .iter()
            .zip(render(expected))
            .position(|(a, b)| *a != b),
        None,
        "{actual}"
    );
}
#[test]
fn spreadsheet_fitted_text_scales_glyphs_and_keeps_the_anchor() {
    for (anchor, x) in [("start", 100), ("middle", 52), ("end", 4)] {
        same(
            &format!(
                r#"<text x="100" y="30" text-anchor="{anchor}" textLength="96" lengthAdjust="spacingAndGlyphs">ABCD</text>"#
            ),
            &format!(r#"<g transform="translate({x} 30) scale(2 1)"><text>ABCD</text></g>"#),
        );
    }
}
#[test]
fn spacing_fitting_moves_characters_without_stretching_the_glyphs() {
    same(
        r#"<text x="10" y="30" textLength="96">ABCD</text>"#,
        r#"<text x="10 38 66 94" y="30">ABCD</text>"#,
    );
    same(
        r#"<text x="10" y="30" textLength="24">ABCD</text>"#,
        r#"<text x="10 14 18 22" y="30">ABCD</text>"#,
    );
    same(
        r#"<text x="10" y="30" textLength="60">A</text>"#,
        r#"<text x="10" y="30">A</text>"#,
    );
}
#[test]
fn word_and_letter_spacing_reach_descendants_and_alignment() {
    same(
        r#"<text x="10" y="30" word-spacing="5">A B C</text>"#,
        r#"<text x="10" y="30">A</text><text x="39" y="30">B</text><text x="68" y="30">C</text>"#,
    );
    same(
        r#"<text x="100" y="30" text-anchor="end" letter-spacing="2">AB<tspan fill="red">CD</tspan></text>"#,
        r#"<text x="44 58" y="30">AB</text><text x="72 86" y="30" fill="red">CD</text>"#,
    );
    same(
        r#"<text x="10" y="30" textLength="98" letter-spacing="2">ABCD</text>"#,
        r#"<text x="10 38 66 94" y="30">ABCD</text>"#,
    );
}
#[test]
fn fitting_spans_preserves_other_text_and_nested_styles() {
    same(
        r#"<text x="10" y="30">A<tspan textLength="48" lengthAdjust="spacingAndGlyphs">BC</tspan>D</text>"#,
        r#"<text x="10" y="30">A</text><g transform="translate(22 30) scale(2 1)"><text>BC</text></g><text x="70" y="30">D</text>"#,
    );
    same(
        r#"<text x="10" y="30" textLength="96" lengthAdjust="spacingAndGlyphs">AB<tspan fill="red">CD</tspan></text>"#,
        r#"<g transform="translate(10 30) scale(2 1)"><text>AB<tspan fill="red">CD</tspan></text></g>"#,
    );
}
#[test]
fn absolute_positions_are_applied_after_fitting_the_text() {
    same(
        r#"<text textLength="96"><tspan x="10" y="30">AB</tspan><tspan x="10" y="60">CD</tspan></text>"#,
        r#"<text x="10 38" y="30">AB</text><text x="10 38" y="60">CD</text>"#,
    );
    same(
        r#"<text x="10" y="30" textLength="96" lengthAdjust="spacingAndGlyphs" dx="5">ABCD</text>"#,
        r#"<g transform="translate(15 30) scale(2 1)"><text>ABCD</text></g>"#,
    );
}

#[test]
fn original_resvg_lengths_units_and_invalid_values_match_positioned_references() {
    for (source, target) in [
        (include_str!("../fixtures/resvg-text-fitting/150.svg"), 150.),
        (
            include_str!("../fixtures/resvg-text-fitting/150-on-tspan.svg"),
            150.,
        ),
        (
            include_str!("../fixtures/resvg-text-fitting/75percent.svg"),
            150.,
        ),
        (
            include_str!("../fixtures/resvg-text-fitting/40mm.svg"),
            40. * 96. / 25.4,
        ),
        (
            include_str!("../fixtures/resvg-text-fitting/negative.svg"),
            115.2,
        ),
        (include_str!("../fixtures/resvg-text-fitting/zero.svg"), 115.2),
        (
            include_str!("../fixtures/resvg-text-fitting/inherit.svg"),
            115.2,
        ),
        (
            include_str!("../fixtures/resvg-text-fitting/150-on-parent.svg"),
            115.2,
        ),
    ] {
        let source = source.replace("Noto Sans", "monospace");
        let start = source.find("<text ").unwrap();
        let end = source.find("</text>").unwrap() + 7;
        let step = (target - 28.8) / 3.;
        let expected = format!(
            r#"{}<text x="20 {} {} {}" y="100">Text</text>{}"#,
            &source[..start],
            20. + step,
            20. + 2. * step,
            20. + 3. * step,
            &source[end..]
        );
        same(&source, &expected);
    }
}
#[test]
fn nested_lengths_preserve_resolved_descendants_and_following_text() {
    same(
        r#"<text x="10" y="30">A<tspan textLength="60">BC</tspan>D</text>"#,
        r#"<text x="10 22 70 82" y="30">ABCD</text>"#,
    );
    same(
        r#"<text x="10" y="30" textLength="120">A<tspan textLength="60">BC</tspan>D</text>"#,
        r#"<text x="10 40 88 118" y="30">ABCD</text>"#,
    );
    same(
        r#"<text x="10" y="30" textLength="168" lengthAdjust="spacingAndGlyphs">A<tspan textLength="60">BC</tspan>D</text>"#,
        r#"<g transform="translate(10 30) scale(2 1)"><text x="0 12 60 72">ABCD</text></g>"#,
    );
}
#[test]
fn negative_spacing_and_font_relative_spacing_keep_visible_glyphs() {
    same(
        r#"<text x="10" y="30" letter-spacing="-2">ABCD</text>"#,
        r#"<text x="10 20 30 40" y="30">ABCD</text>"#,
    );
    same(
        r#"<text x="10" y="30" word-spacing="-4">A B</text>"#,
        r#"<text x="10" y="30">A</text><text x="30" y="30">B</text>"#,
    );
    same(
        r#"<text x="10" y="30" word-spacing=".5em">A B</text>"#,
        r#"<text x="10" y="30">A</text><text x="44" y="30">B</text>"#,
    );
}

#[test]
fn upstream_fitted_span_and_nested_lines_keep_their_text_origins() {
    for (source, replacement) in [
        (
            include_str!("../fixtures/resvg-text-fitting/on-a-single-tspan.svg"),
            r#"<text x="20" y="100" xml:space="preserve">Some </text><text x="56 80.266666667 104.533333333 128.8" y="100">long</text><text x="136" y="100" xml:space="preserve"> text</text>"#,
        ),
        (
            include_str!("../fixtures/resvg-text-fitting/on-text-and-tspan.svg"),
            r#"<text x="20 25.3 30.6 35.9 41.2" y="100">Text1</text><text x="20 50.3 80.6 110.9 141.2" y="140">Text2</text>"#,
        ),
    ] {
        let source = source.replace("Noto Sans", "monospace");
        let start = source.find("<text ").unwrap();
        let end = source.find("</text>").unwrap() + 7;
        let expected = format!("{}{replacement}{}", &source[..start], &source[end..]);
        same(&source, &expected);
    }
}

#[test]
fn inherited_relative_spacing_uses_the_declaring_font_size() {
    same(
        r#"<text x="10" y="30" word-spacing=".5em">A<tspan font-size="10"> B</tspan></text>"#,
        r#"<text x="10" y="30">A</text><text x="38" y="30" font-size="10">B</text>"#,
    );
    same(
        r#"<text x="10" y="30">A<a textLength="100">BC</a>D</text>"#,
        r#"<text x="10" y="30">ABCD</text>"#,
    );
}

#[test]
fn captured_spreadsheet_fitted_numbers_and_justified_text_remain_searchable() {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        include_bytes!("../fixtures/spreadsheet-print-fitting.svg"),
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
        .exec("rsvg-convert -f pdf in.svg -o out.pdf && pdftotext out.pdf -")
        .unwrap();
    assert_eq!((r.exit_code, r.stderr.as_str()), (0, ""));
    let text = r.stdout.split_whitespace().collect::<Vec<_>>().join(" ");
    for expected in [
        "A long product description",
        "123456789012345",
        "This paragraph has enough words",
        "multiple lines in a cell.",
    ] {
        assert!(text.contains(expected), "{text}");
    }
}
#[test]
fn excessive_spacing_or_fitting_does_not_replace_an_existing_export() {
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
        r#"letter-spacing="1e308""#,
        r#"font-size="1e308" word-spacing="2em""#,
        r#"font-size="0.000001" textLength="1e308" lengthAdjust="spacingAndGlyphs""#,
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.svg",
            format!(r#"<svg width="100" height="100"><text {attributes}>ABCD</text></svg>"#)
                .as_bytes(),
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
        let r = shell.exec("rsvg-convert -f pdf in.svg -o output").unwrap();
        assert_ne!(r.exit_code, 0, "{attributes}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/output", &Default::default())).unwrap(),
            b"existing"
        );
    }
}

#[test]
fn anchored_y_only_lines_and_backward_offsets_follow_browser_positions() {
    same(
        r#"<text x="100" y="30" text-anchor="end">A<tspan y="60">B</tspan></text>"#,
        r#"<text x="88" y="30">A</text><text x="100" y="60">B</text>"#,
    );
    same(
        r#"<text x="100" y="30">A<tspan dx="-30">B</tspan></text>"#,
        r#"<text x="118" y="30">A</text><text x="100" y="30">B</text>"#,
    );
}
