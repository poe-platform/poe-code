use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;
fn render(body: &str) -> Vec<[u8; 4]> {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        format!(
            r#"<svg width="300" height="120" font-family="monospace" font-size="20">{body}</svg>"#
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
    let result = shell.exec("rsvg-convert -f png in.svg -o out.png").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    terminal_png_rust::png::decode(
        &run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
        1024 * 1024,
    )
    .unwrap()
    .pixels
}
#[test]
fn spreadsheet_underlines_and_strikes_retain_font_metrics_and_color() {
    for (line, y) in [
        ("underline", 42.6),
        ("line-through", 33.1),
        ("overline", 19.1),
    ] {
        let actual = render(&format!(
            r#"<text x="10" y="40" style="text-decoration-line:{line}" fill="blue">A A</text>"#
        ));
        let expected = render(&format!(
            r#"<rect x="10" y="{y}" width="36" height="1" fill="blue"/><text x="10" y="40" fill="blue">A A</text>"#
        ));
        assert_eq!(
            actual
                .iter()
                .zip(&expected)
                .enumerate()
                .find(|(_, (a, b))| a != b),
            None,
            "{line}"
        );
    }
}
#[test]
fn decorations_propagate_without_taking_child_color_or_size() {
    let actual = render(
        r#"<text x="10" y="40" fill="red" text-decoration="underline">A<tspan fill="blue" font-size="10" text-decoration="none">A</tspan>A</text>"#,
    );
    let expected = render(
        r#"<rect x="10" y="42.6" width="30" height="1" fill="red"/><text x="10" y="40" fill="red">A<tspan fill="blue" font-size="10">A</tspan>A</text>"#,
    );
    assert_eq!(
        actual
            .iter()
            .zip(&expected)
            .enumerate()
            .find(|(_, (a, b))| a != b),
        None
    );
}
#[test]
fn outer_group_decoration_uses_the_texts_paint_and_survives_none() {
    assert_eq!(
        render(
            r#"<g fill="red" text-decoration="underline"><text x="10" y="40" fill="blue" text-decoration="none">A A</text></g>"#
        ),
        render(r#"<text x="10" y="40" fill="blue" text-decoration="underline">A A</text>"#)
    );
    let p = render(r#"<g text-decoration="underline"><text x="10" y="40">A A</text></g>"#);
    assert!(p[43 * 300 + 25][3] > 0);
}
#[test]
fn double_lines_and_css_shorthand_cascade_are_preserved() {
    let p = render(
        r#"<text x="10" y="40" style="text-decoration:underline double red;fill:blue">A A</text>"#,
    );
    assert_eq!(
        p,
        render(
            r#"<rect x="10" y="42.6" width="36" height="1" fill="red"/><rect x="10" y="44.6" width="36" height="1" fill="red"/><text x="10" y="40" fill="blue">A A</text>"#
        )
    );
    assert_eq!(
        render(
            r#"<text x="10" y="40" style="text-decoration:underline double red;text-decoration-line:line-through;text-decoration-style:solid">A A</text>"#
        ),
        render(
            r#"<text x="10" y="40" style="text-decoration-line:line-through;text-decoration-color:red">A A</text>"#
        )
    );
}

fn same(actual: &str, expected: &str) {
    let a = render(actual);
    let b = render(expected);
    assert_eq!(
        a.iter().zip(&b).enumerate().find(|(_, (a, b))| a != b),
        None,
        "{actual}"
    );
}
#[test]
fn original_resvg_spans_coordinate_lists_and_single_character_fitting() {
    for (source, rectangles) in [
        (
            include_str!("../fixtures/resvg-decorations/outside-the-text-element.svg"),
            r#"<rect x="50" y="106.24" width="115.2" height="2.4"/>"#,
        ),
        (
            include_str!("../fixtures/resvg-decorations/style-resolving-4.svg"),
            r#"<rect x="50" y="106" width="115.2" height="10"/><rect x="50" y="166.24" width="115.2" height="2.4"/>"#,
        ),
        (
            include_str!("../fixtures/resvg-decorations/with-textLength-on-a-single-character.svg"),
            r#"<rect x="80" y="108.32" width="38.4" height="3.2" fill="green"/>"#,
        ),
        (
            include_str!("../fixtures/resvg-decorations/underline-with-dy-list-1.svg"),
            r#"<rect x="49" y="86.24" width="28.8" height="2.4"/><rect x="77.8" y="96.24" width="28.8" height="2.4"/><rect x="106.6" y="106.24" width="28.8" height="2.4"/><rect x="135.4" y="116.24" width="28.8" height="2.4"/>"#,
        ),
        (
            include_str!("../fixtures/resvg-decorations/underline-with-y-list.svg"),
            r#"<rect x="49" y="86.24" width="28.8" height="2.4"/><rect x="77.8" y="96.24" width="28.8" height="2.4"/><rect x="106.6" y="116.24" width="28.8" height="2.4"/><rect x="135.4" y="126.24" width="28.8" height="2.4"/>"#,
        ),
    ] {
        let source = source.replace("Noto Sans", "monospace");
        let expected = source
            .replace("text-decoration=\"underline\"", "")
            .replace("</svg>", &format!("{rectangles}</svg>"));
        same(&source, &expected);
    }
}
#[test]
fn fitted_multiline_hidden_and_clipped_decorations_follow_text_geometry() {
    same(
        r#"<text x="100" y="40" textLength="60" lengthAdjust="spacingAndGlyphs" text-anchor="end" text-decoration="underline">AB</text>"#,
        r#"<rect x="40" y="42.6" width="60" height="1"/><text x="100" y="40" textLength="60" lengthAdjust="spacingAndGlyphs" text-anchor="end">AB</text>"#,
    );
    same(
        r#"<text x="10" y="40" text-decoration="underline">A<tspan visibility="hidden">B</tspan>C<tspan x="10" y="70">D</tspan></text>"#,
        r#"<rect x="10" y="42.6" width="12" height="1"/><rect x="34" y="42.6" width="12" height="1"/><rect x="10" y="72.6" width="12" height="1"/><text x="10" y="40">A<tspan visibility="hidden">B</tspan>C<tspan x="10" y="70">D</tspan></text>"#,
    );
    same(
        r#"<defs><clipPath id="c"><rect width="25" height="120"/></clipPath></defs><g clip-path="url(#c)" transform="translate(10 10)"><text x="10" y="40" text-decoration="underline">AB</text></g>"#,
        r#"<defs><clipPath id="c"><rect width="25" height="120"/></clipPath></defs><g clip-path="url(#c)" transform="translate(10 10)"><rect x="10" y="42.6" width="24" height="1"/><text x="10" y="40">AB</text></g>"#,
    );
}
#[test]
fn unsupported_decoration_effects_preserve_existing_outputs() {
    let fs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for style in [
        "text-decoration:underline wavy",
        "text-decoration-line:spelling-error",
    ] {
        run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.svg", format!(r#"<svg width="100" height="100"><text x="10" y="30" style="{style}">Test</text></svg>"#).as_bytes(), &Default::default())).unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.pdf",
            b"original",
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("rsvg-convert -f pdf in.svg -o out.pdf").unwrap();
        assert_ne!(result.exit_code, 0, "{style}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"original"
        );
    }
}

#[test]
fn captured_spreadsheet_decorations_keep_the_text_and_overflow_masks() {
    let source = include_str!("../fixtures/spreadsheet-print-decorations.svg");
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        source.as_bytes(),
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
    let result=shell.exec("rsvg-convert -f pdf in.svg -o out.pdf && pdftotext out.pdf - && rsvg-convert -f png in.svg -o out.png").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    for text in ["Underlined revenue", "Previous estimate", "Revised total"] {
        assert!(result.stdout.contains(text), "{}", result.stdout);
    }
    // Compare with the same captured page without decorations. Both still use
    // the actual gridline masks, so differences must be text decoration paint.
    let plain = source
        .replace(
            "text-decoration-line:underline line-through",
            "text-decoration-line:none",
        )
        .replace(
            "text-decoration-line:underline",
            "text-decoration-line:none",
        )
        .replace(
            "text-decoration-line:line-through",
            "text-decoration-line:none",
        );
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/plain.svg",
        plain.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("rsvg-convert -f png plain.svg -o plain.png")
        .unwrap();
    assert_eq!(result.exit_code, 0);
    let a = terminal_png_rust::png::decode(
        &run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
        1024 * 1024,
    )
    .unwrap();
    let b = terminal_png_rust::png::decode(
        &run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/plain.png",
            &Default::default(),
        ))
        .unwrap(),
        1024 * 1024,
    )
    .unwrap();
    assert_eq!((a.width, a.height), (480, 140));
    for row in 0..3 {
        assert!(
            a.pixels[row * 28 * 480..(row + 1) * 28 * 480]
                .iter()
                .zip(&b.pixels[row * 28 * 480..(row + 1) * 28 * 480])
                .filter(|(a, b)| a != b)
                .count()
                > 30,
            "row {row}"
        );
    }
    assert_eq!(a.pixels[3 * 28 * 480..], b.pixels[3 * 28 * 480..]);
}
