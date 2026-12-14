use safe_bash_rust::vfs::fuse_runtime::*;
// WPT SVG image fixtures by Sam Weinig and WPT contributors, revision 974ca79a79f9060defc1fa447970e6a65ef50882.
// Original HTML and reference assertions are retained; see fixtures/LICENSE.wpt.
use safe_bash_rust::commands::archive::base64_encode;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;
fn image(svg: &str, attrs: &str) -> String {
    format!(
        r#"<image {attrs} preserveAspectRatio="none" href="data:image/svg+xml;base64,{}"/>"#,
        base64_encode(svg.as_bytes())
    )
}
fn render(svg: &str) -> Vec<u8> {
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
    let result = shell
        .exec("rsvg-convert -f pdf in.svg -o out.pdf && pdftoppm -r 96 -singlefile out.pdf out")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.ppm", &Default::default())).unwrap()
}
#[test]
fn embedded_svg_documents_keep_their_viewboxes_and_reference_scope() {
    let inner = r##"<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20" viewBox="10 20 40 20"><defs><clipPath id="clip"><rect x="20" y="25" width="20" height="10"/></clipPath></defs><rect x="10" y="20" width="40" height="20" fill="red" clip-path="url(#clip)"/></svg>"##;
    let embedded = image(inner, r#"x="10" y="10" width="80" height="60""#);
    let source = format!(
        r##"<svg width="100" height="80"><defs><clipPath id="clip"><rect width="1" height="1"/></clipPath></defs><rect width="100" height="80" fill="white"/>{embedded}<rect x="90" y="70" width="10" height="10" fill="blue"/></svg>"##
    );
    let expected = r#"<svg width="100" height="80"><rect width="100" height="80" fill="white"/><rect x="30" y="25" width="40" height="30" fill="red"/><rect x="90" y="70" width="10" height="10" fill="blue"/></svg>"#;
    assert!(render(&source) == render(expected));
}
#[test]
fn embedded_svg_viewbox_only_sizes_and_percent_images_follow_the_parent_viewport() {
    let inner = r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect x="10" y="5" width="20" height="10" fill="red"/></svg>"#;
    let embedded = image(inner, r#"x="10%" y="12.5%" width="80%" height="75%""#);
    let source = format!(
        r#"<svg width="100" height="80"><rect width="100" height="80" fill="white"/>{embedded}</svg>"#
    );
    let expected = r#"<svg width="100" height="80"><rect width="100" height="80" fill="white"/><rect x="30" y="25" width="40" height="30" fill="red"/></svg>"#;
    assert!(render(&source) == render(expected));
}
#[test]
fn image_documents_clip_overflow_reset_styles_and_support_nested_images() {
    let leaf = r#"<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" overflow="visible"><rect x="-20" y="-20" width="60" height="60" fill="red"/><line x1="5" y1="10" x2="15" y2="10" stroke="blue" stroke-width="4"/></svg>"#;
    let middle = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40">{}</svg>"#,
        image(leaf, r#"x="10" y="10" width="20" height="20""#)
    );
    let source = format!(
        r#"<svg width="60" height="60"><rect width="60" height="60" fill="white"/><g fill="green" stroke-linecap="round" stroke-dasharray="1 2">{}</g></svg>"#,
        image(&middle, r#"x="10" y="10" width="40" height="40""#)
    );
    let expected = r#"<svg width="60" height="60"><rect width="60" height="60" fill="white"/><rect x="20" y="20" width="20" height="20" fill="red"/><line x1="25" y1="30" x2="35" y2="30" stroke="blue" stroke-width="4"/></svg>"#;
    assert!(render(&source) == render(expected));
}

#[test]
fn upstream_svg_image_fitting_uses_the_image_ratio_and_keeps_documents_independent() {
    fn svg(html: &str) -> String {
        // HTML permits literal angle brackets inside these double-quoted URLs.
        // Serialize their values as XML without changing the referenced images.
        html[html.find("<svg width=").unwrap()..html.rfind("</svg>").unwrap() + 6]
            .split('"')
            .enumerate()
            .map(|(index, part)| {
                if index % 2 == 0 {
                    part.to_owned()
                } else {
                    part.replace('&', "&amp;")
                        .replace('<', "&lt;")
                        .replace('>', "&gt;")
                }
            })
            .collect::<Vec<_>>()
            .join("\"")
    }
    for (name, source, reference) in [
        (
            "image-preserveaspectratio-ignores-svg-root-viewbox",
            include_str!(
                "../fixtures/wpt-svg-images/image-preserveaspectratio-ignores-svg-root-viewbox.html"
            ),
            include_str!(
                "../fixtures/wpt-svg-images/image-preserveaspectratio-ignores-svg-root-viewbox-ref.html"
            ),
        ),
        (
            "image-preserveaspectratio-meet-svg-viewbox-only",
            include_str!(
                "../fixtures/wpt-svg-images/image-preserveaspectratio-meet-svg-viewbox-only.html"
            ),
            include_str!(
                "../fixtures/wpt-svg-images/image-preserveaspectratio-meet-svg-viewbox-only-ref.html"
            ),
        ),
        (
            "image-preserveaspectratio-meet-svg-with-size",
            include_str!(
                "../fixtures/wpt-svg-images/image-preserveaspectratio-meet-svg-with-size.html"
            ),
            include_str!(
                "../fixtures/wpt-svg-images/image-preserveaspectratio-meet-svg-with-size-ref.html"
            ),
        ),
        (
            "image-preserveaspectratio-none-shared-document",
            include_str!(
                "../fixtures/wpt-svg-images/image-preserveaspectratio-none-shared-document.html"
            ),
            include_str!(
                "../fixtures/wpt-svg-images/image-preserveaspectratio-none-shared-document-ref.html"
            ),
        ),
        (
            "image-preserveaspectratio-none-svg-viewbox-only",
            include_str!(
                "../fixtures/wpt-svg-images/image-preserveaspectratio-none-svg-viewbox-only.html"
            ),
            include_str!(
                "../fixtures/wpt-svg-images/image-preserveaspectratio-none-svg-viewbox-only-ref.html"
            ),
        ),
        (
            "image-preserveaspectratio-overrides-svg-root",
            include_str!(
                "../fixtures/wpt-svg-images/image-preserveaspectratio-overrides-svg-root.html"
            ),
            include_str!(
                "../fixtures/wpt-svg-images/image-preserveaspectratio-overrides-svg-root-ref.html"
            ),
        ),
        (
            "image-preserveaspectratio-slice-svg",
            include_str!("../fixtures/wpt-svg-images/image-preserveaspectratio-slice-svg.html"),
            include_str!("../fixtures/wpt-svg-images/image-preserveaspectratio-slice-svg-ref.html"),
        ),
    ] {
        assert!(render(&svg(source)) == render(&svg(reference)), "{name}");
    }
}

#[test]
fn zero_image_regions_do_not_decode_or_paint_children() {
    let source = r#"<svg width="20" height="20"><rect width="20" height="20" fill="white"/><image width="0" height="20" href="unavailable"><rect width="20" height="20" fill="red"/></image></svg>"#;
    let expected =
        r#"<svg width="20" height="20"><rect width="20" height="20" fill="white"/></svg>"#;
    assert!(render(source) == render(expected));
}
#[test]
fn percent_encoded_svg_images_preserve_local_references() {
    let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><defs><clipPath id="clip"><rect x="5" y="5" width="10" height="10"/></clipPath></defs><rect width="20" height="20" clip-path="url(#clip)" fill="red"/></svg>"##;
    let encoded: String = svg.bytes().map(|b| format!("%{b:02X}")).collect();
    let source = format!(
        r#"<svg width="20" height="20"><rect width="20" height="20" fill="white"/><image width="20" height="20" href="data:image/svg+xml;charset=utf-8,{encoded}"/></svg>"#
    );
    let expected = r#"<svg width="20" height="20"><rect width="20" height="20" fill="white"/><rect x="5" y="5" width="10" height="10" fill="red"/></svg>"#;
    assert!(render(&source) == render(expected));
}
#[test]
fn invalid_or_excessive_image_documents_preserve_the_destination() {
    let fs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let missing_local = r##"<svg width="20" height="20"><rect width="20" height="20" clip-path="url(#outer)"/></svg>"##;
    let mut cases = vec![
        image("<html/>", r#"width="20" height="20""#),
        image("<svg>", r#"width="20" height="20""#),
        image(missing_local, r#"width="20" height="20""#),
        image(
            r#"<svg width="-20" height="20"/>"#,
            r#"width="20" height="20""#,
        ),
        image(
            r#"<svg width="20" height="20"/>"#,
            r#"width="-20" height="20""#,
        ),
    ];
    for href in [
        "file:///secret.svg",
        "https://invalid.example/image.svg",
        "data:image/png;base64,AAAA",
        "data:image/svg+xml;base64,###",
        "data:image/svg+xml,%FG",
        "data:image/svg+xml,%FF",
    ] {
        cases.push(format!(r#"<image width="20" height="20" href="{href}"/>"#));
    }
    for case in cases {
        run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.svg", format!(r#"<svg width="20" height="20"><defs><clipPath id="outer"><rect width="20" height="20"/></clipPath></defs>{case}</svg>"#).as_bytes(), &Default::default())).unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.pdf",
            b"original",
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("rsvg-convert -f pdf in.svg -o out.pdf").unwrap();
        assert_ne!(result.exit_code, 0, "{case}");
        assert!(!result.stderr.is_empty());
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"original"
        );
    }
    // A small outer image must not reset the parser's nesting budget.
    let inner = format!(
        "<svg width='20' height='20'>{}<rect width='20' height='20'/>{}</svg>",
        "<g>".repeat(64),
        "</g>".repeat(64)
    );
    let source = format!(
        "<svg width='20' height='20'>{}{}{}</svg>",
        "<g>".repeat(64),
        image(&inner, r#"width="20" height="20""#),
        "</g>".repeat(64)
    );
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        source.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("rsvg-convert -f pdf in.svg -o out.pdf").unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(result.stderr.contains("limit"), "{}", result.stderr);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
        b"original"
    );
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_memory_bytes: 4096,
        ..Default::default()
    });
    let inner = format!(
        "<svg width='20' height='20'>{}</svg>",
        "<rect width='20' height='20'/>".repeat(30)
    );
    let source = format!(
        "<svg width='20' height='20'>{}</svg>",
        image(&inner, r#"width="20" height="20""#).repeat(4)
    );
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        source.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("rsvg-convert -f pdf in.svg -o out.pdf").unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(result.stderr.contains("limit"), "{}", result.stderr);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
        b"original"
    );
}

#[test]
fn image_auto_dimensions_use_the_embedded_intrinsic_ratio() {
    for (root_dimensions, image_dimensions, top) in [
        (r#"width="80""#, r#"width="80" height="80""#, 30),
        (r#"height="40""#, r#"width="80" height="80""#, 30),
        (
            r#"width="100%" height="auto""#,
            r#"width="80" height="80""#,
            30,
        ),
        (r#"width="80" height="40""#, r#"width="80""#, 10),
        (r#"width="80" height="40""#, r#"height="40""#, 10),
        (
            r#"width="80" height="40""#,
            r#"width="auto" height="auto""#,
            10,
        ),
    ] {
        let inner = format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" {root_dimensions} viewBox="0 0 40 20"><rect width="40" height="20" fill="red"/></svg>"#
        );
        let source = format!(
            r#"<svg width="100" height="100"><rect width="100" height="100" fill="white"/><image x="10" y="10" {image_dimensions} href="data:image/svg+xml;base64,{}"/></svg>"#,
            base64_encode(inner.as_bytes())
        );
        let expected = format!(
            r#"<svg width="100" height="100"><rect width="100" height="100" fill="white"/><rect x="10" y="{top}" width="80" height="40" fill="red"/></svg>"#
        );
        assert!(
            render(&source) == render(&expected),
            "{root_dimensions}; {image_dimensions}"
        );
    }
}

#[test]
fn upstream_image_auto_height_follows_its_intrinsic_ratio() {
    // Give the reference the source canvas; its asserted 100x100 rectangle is unchanged.
    let reference = include_str!("../fixtures/wpt-svg-images/green-rect-100x100.svg").replacen(
        "<svg",
        "<svg width=\"200\" height=\"200\"",
        1,
    );
    assert!(
        render(include_str!(
            "../fixtures/wpt-svg-images/image-embedding-svg-with-auto-height.svg"
        )) == render(&reference)
    );
}
