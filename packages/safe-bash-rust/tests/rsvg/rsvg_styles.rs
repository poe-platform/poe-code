use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;
fn render(svg: &str) -> Vec<[u8; 4]> {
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
    let r = shell.exec("rsvg-convert -f png in.svg -o out.png").unwrap();
    assert_eq!((r.exit_code, r.stderr.as_str()), (0, ""));
    terminal_png_rust::png::decode(
        &run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
        1024 * 1024,
    )
    .unwrap()
    .pixels
}
#[test]
fn spreadsheet_palette_rules_and_current_color_reach_nested_elements() {
    let p = render(
        r##"<svg width="60" height="20"><style>svg{color-scheme:light;font:12px Arial,sans-serif;--paper:#fff;--ink:#008000;color:var(--ink)}text{fill:currentColor}rect{fill:var(--paper)}</style><rect width="60" height="20"/><g style="--paper:currentColor;color:red"><rect x="20" width="20" height="20"/></g><rect x="40" width="20" height="20" style="fill:var(--missing, var(--ink))"/></svg>"##,
    );
    assert_eq!(p[10 * 60 + 10], [255, 255, 255, 255]);
    assert_eq!(p[10 * 60 + 30], [255, 0, 0, 255]);
    assert_eq!(p[10 * 60 + 50], [0, 128, 0, 255]);
}
#[test]
fn css_specificity_importance_order_and_explicit_inheritance() {
    let p = render(
        r##"<svg width="60" height="20"><style>rect{fill:red}#selected{fill:green}.cell{fill:blue}g > rect.cell{fill:yellow !important}rect.cell{fill:lime !important}</style><rect id="selected" class="cell" width="20" height="20" fill="pink"/><g fill="purple"><rect class="cell" x="20" width="20" height="20" style="fill:blue"/><rect class="cell" x="40" width="20" height="20" style="fill:inherit !important"/></g></svg>"##,
    );
    assert_eq!(p[10 * 60 + 10], [0, 255, 0, 255]);
    assert_eq!(p[10 * 60 + 30], [255, 255, 0, 255]);
    assert_eq!(p[10 * 60 + 50], [128, 0, 128, 255]);
}
#[test]
fn variables_freeze_on_inheritance_and_cycles_use_the_callers_fallback() {
    let p = render(
        r##"<svg width="60" height="20" style="--x:red;--saved:var(--x)"><g style="--x:blue;--a:var(--b,red);--b:var(--a)"><rect width="20" height="20" fill="var(--saved)"/><rect x="20" width="20" height="20" fill="var(--a,green)"/><rect x="40" width="20" height="20" fill="var(--b,var(--x))"/></g></svg>"##,
    );
    assert_eq!(p[10 * 60 + 10], [255, 0, 0, 255]);
    assert_eq!(p[10 * 60 + 30], [0, 128, 0, 255]);
    assert_eq!(p[10 * 60 + 50], [0, 0, 255, 255]);
}
#[test]
fn styles_apply_to_embedded_svg_with_separate_cascade() {
    let nested = r##"<svg width="20" height="20"><style>rect{fill:green}</style><rect width="20" height="20"/></svg>"##;
    let data = safe_bash_rust::commands::archive::base64_encode(nested.as_bytes());
    let p = render(&format!(
        r##"<svg width="60" height="20"><style>rect{{fill:red}}</style><rect width="60" height="20"/><image x="20" width="20" height="20" href="data:image/svg+xml;base64,{data}"/></svg>"##
    ));
    assert_eq!(p[10 * 60 + 10], [255, 0, 0, 255]);
    assert_eq!(p[10 * 60 + 30], [0, 128, 0, 255]);
    assert_eq!(p[10 * 60 + 50], [255, 0, 0, 255]);
}
#[test]
fn unsupported_css_and_excessive_variable_expansion_preserve_destination() {
    let fs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let mut bomb = String::from("--v0:xxxxxxxx;");
    for i in 1..24 {
        bomb.push_str(&format!("--v{i}:var(--v{})var(--v{});", i - 1, i - 1));
    }
    for body in [
        "<style>@import url(https://example.test/colors.css);</style>".into(),
        "<style>rect:hover{fill:red}</style>".into(),
        "<style>@media (min-width:10px){rect{fill:red}}</style>".into(),
        "<style>@media print{rect{fill:red}</style>".into(),
        format!(
            "<style>{}rect{{fill:red}}{}</style>",
            "@media print{".repeat(40),
            "}".repeat(40)
        ),
        format!(r#"<style>svg{{{bomb}}}rect{{fill:var(--v23)}}</style>"#),
        "<style>rect{fill:url(https://example.test/paint.svg)}</style>".into(),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.svg",
            format!(r#"<svg width="60" height="20">{body}<rect width="60" height="20"/></svg>"#)
                .as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out",
            b"original",
            &Default::default(),
        ))
        .unwrap();
        let r = shell.exec("rsvg-convert -f pdf in.svg -o out").unwrap();
        assert_ne!(r.exit_code, 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
            b"original"
        );
    }
}

#[test]
fn original_wpt_variable_lengths_defaults_and_missing_values() {
    for (source, color) in [
        (
            include_str!("../fixtures/wpt-svg-styles/css-var-on-length-attributes-02.svg"),
            [0, 0, 0, 0],
        ),
        (
            include_str!("../fixtures/wpt-svg-styles/css-var-on-length-attributes-04.svg"),
            [0, 0, 0, 0],
        ),
        (
            include_str!("../fixtures/wpt-svg-styles/css-var-on-length-attributes-01.svg"),
            [0, 128, 0, 255],
        ),
        (
            include_str!("../fixtures/wpt-svg-styles/css-var-on-length-attributes-03.svg"),
            [0, 128, 0, 255],
        ),
        (
            include_str!("../fixtures/wpt-svg-styles/css-var-on-length-attributes-05.svg"),
            [0, 0, 0, 0],
        ),
    ] {
        let source = source
            .lines()
            .filter(|l| !l.contains("<html:link"))
            .collect::<Vec<_>>()
            .join("\n")
            .replacen("<svg ", "<svg width=\"120\" height=\"120\" ", 1);
        let p = render(&source);
        assert_eq!(p[50 * 120 + 50], color);
        assert_eq!(p[110 * 120 + 110], [0, 0, 0, 0]);
    }
}
#[test]
fn comments_strings_case_sensitive_names_and_xml_escaping_are_preserved() {
    let p = render(
        r##"<svg width="60" height="20"><style>/* rect {fill:red} */RECT{fill:red} rect{fill:green} .Case{fill:blue} .case{fill:red} #a\:b{fill:yellow}</style><rect class="Case" width="20" height="20"/><rect id="a:b" x="20" width="20" height="20"/><rect x="40" width="20" height="20" style="--unused:';!var(--x)';fill:green;--literal:&quot;a&amp;b&quot;"/></svg>"##,
    );
    assert_eq!(p[10 * 60 + 10], [0, 0, 255, 255]);
    assert_eq!(p[10 * 60 + 30], [255, 255, 0, 255]);
    assert_eq!(p[10 * 60 + 50], [0, 128, 0, 255]);
}

#[test]
fn css_does_not_rewrite_identity_and_hidden_groups_allow_visible_children() {
    let p = render(
        r##"<svg width="60" height="20"><style>clipPath{id:changed}g{visibility:hidden}g > rect{visibility:visible;fill:green}</style><defs><clipPath id="keep"><rect width="30" height="20"/></clipPath></defs><g><rect width="60" height="20" clip-path="url(#keep)"/></g></svg>"##,
    );
    assert_eq!(p[10 * 60 + 10], [0, 128, 0, 255]);
    assert_eq!(p[10 * 60 + 50], [0, 0, 0, 0]);
}
#[test]
fn embedded_styles_resolve_before_intrinsic_image_sizing() {
    let nested = r##"<svg><style>svg{width:20px;height:5px}rect{fill:green}</style><rect width="100%" height="100%"/></svg>"##;
    let data = safe_bash_rust::commands::archive::base64_encode(nested.as_bytes());
    let p = render(&format!(
        r##"<svg width="60" height="20"><image width="40" href="data:image/svg+xml;base64,{data}"/></svg>"##
    ));
    assert_eq!(p[8 * 60 + 38], [0, 128, 0, 255]);
    assert_eq!(p[18 * 60 + 38], [0, 0, 0, 0]);
    assert_eq!(p[18 * 60 + 50], [0, 0, 0, 0]);
}

#[test]
fn font_shorthand_and_relative_sizes_match_explicit_svg_text() {
    let styled = render(
        r##"<svg width="180" height="50"><style>svg{font:italic bold 24px Arial,sans-serif;color:blue}text{fill:currentColor}g{font-size:50%}</style><g><text x="10" y="25">Résumé</text></g></svg>"##,
    );
    let reference = render(
        r##"<svg width="180" height="50"><text x="10" y="25" font-family="Arial,sans-serif" font-size="12" font-style="italic" font-weight="bold" fill="blue">Résumé</text></svg>"##,
    );
    assert_eq!(
        styled.iter().zip(&reference).position(|(a, b)| a != b),
        None
    );
}

#[test]
fn captured_spreadsheet_print_page_retains_styles_and_searchable_values() {
    // Captured print-page for A1:C4, Letter, with A1:A3 = Résumé, 東京, 123.45
    // and WrapText enabled. Retain the page's original embedded SVG documents.
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        include_bytes!("../fixtures/spreadsheet-print-styles.svg"),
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
    assert_eq!(
        r.stdout.split_whitespace().collect::<Vec<_>>(),
        ["Résumé", "東京", "123.45"]
    );
    assert!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
            .unwrap()
            .len()
            < 200_000
    );
}

#[test]
fn css_initial_resets_inherited_stroke_properties() {
    let styled = render(
        r#"<svg width="60" height="20" stroke="red" stroke-width="4" stroke-dasharray="2 2"><path d="M2 10H58" style="stroke-dasharray:initial"/></svg>"#,
    );
    let reference = render(
        r#"<svg width="60" height="20"><path d="M2 10H58" stroke="red" stroke-width="4"/></svg>"#,
    );
    assert_eq!(
        styled.iter().zip(&reference).position(|(a, b)| a != b),
        None
    );
}

#[test]
fn print_media_keeps_light_palette_and_preserves_rule_order() {
    let pixels = render(
        r##"<svg width="60" height="20"><style>rect{fill:red}@media not all{rect{fill:purple} @media print {rect{fill:pink}}}@media print{rect{fill:green}}@media (prefers-color-scheme: dark){rect{fill:white}}@media (prefers-color-scheme: light){.last{fill:blue}}rect.last{fill:yellow}</style><rect width="20" height="20"/><rect class="last" x="20" width="20" height="20"/></svg>"##,
    );
    assert_eq!(pixels[10 * 60 + 10], [0, 128, 0, 255]);
    assert_eq!(pixels[10 * 60 + 30], [255, 255, 0, 255]);
}

#[test]
fn inactive_media_does_not_fetch_external_rules_or_apply_declarations() {
    let pixels = render(
        r##"<svg width="60" height="20"><style media="screen">@import url(https://example.test/no.css);</style><style>@media screen {rect:hover {fill:url(no.svg)}} @media print, screen {rect{fill:green}} @media not all {rect{--ignored:"}";fill:blue}}</style><rect width="60" height="20"/></svg>"##,
    );
    assert_eq!(pixels[10 * 60 + 10], [0, 128, 0, 255]);
}
