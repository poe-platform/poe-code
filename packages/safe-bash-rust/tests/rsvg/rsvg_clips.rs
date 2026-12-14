use safe_bash_rust::vfs::fuse_runtime::*;
// Original source/reference SVG pairs from librsvg reftests at
// a6ab2529560de5e17551a9ca3ed9e8a9b9bc9a2e. Copyright the librsvg
// contributors; LGPL-2.1-or-later (fixtures/LICENSE.librsvg).
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;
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
fn upstream_clips_preserve_shapes_target_transforms_and_use_transforms() {
    for (source, reference) in [
        (
            include_str!("../fixtures/rsvg-clips/clip-path-simple.svg"),
            include_str!("../fixtures/rsvg-clips/clip-path-simple-ref.svg"),
        ),
        (
            include_str!("../fixtures/rsvg-clips/clip-path-transformed-elt.svg"),
            include_str!("../fixtures/rsvg-clips/clip-path-transformed-elt-ref.svg"),
        ),
        (
            include_str!("../fixtures/rsvg-clips/clip-path-use-element-transform.svg"),
            include_str!("../fixtures/rsvg-clips/clip-path-use-element-transform-ref.svg"),
        ),
        (
            include_str!("../fixtures/rsvg-clips/clip-path-use-transform-element-transform.svg"),
            include_str!("../fixtures/rsvg-clips/clip-path-use-transform-element-transform-ref.svg"),
        ),
        (
            include_str!("../fixtures/rsvg-clips/clip-path-use-x-y-transform-element-transform.svg"),
            include_str!(
                "../fixtures/rsvg-clips/clip-path-use-x-y-transform-element-transform-ref.svg"
            ),
        ),
    ] {
        let actual = render(source);
        let expected = render(reference);
        let mut parts = expected.splitn(4, |&byte| byte == b'\n');
        parts.next();
        let size = std::str::from_utf8(parts.next().unwrap()).unwrap();
        let mut size = size.split_whitespace().map(|n| n.parse::<usize>().unwrap());
        let (width, height) = (size.next().unwrap(), size.next().unwrap());
        parts.next();
        let pixels = parts.next().unwrap();
        let header = expected.len() - pixels.len();
        assert_eq!(actual.len(), expected.len());
        assert_eq!(actual[..header], expected[..header]);
        // Separate clip/fill coverage can round diagonal edges a few levels
        // differently. Solid interiors must still match exactly.
        for y in 0..height {
            for x in 0..width {
                let position = (y * width + x) * 3;
                let flat = (y.saturating_sub(1)..=(y + 1).min(height - 1)).all(|row| {
                    (x.saturating_sub(1)..=(x + 1).min(width - 1)).all(|column| {
                        pixels[(row * width + column) * 3..(row * width + column) * 3 + 3]
                            == pixels[position..position + 3]
                    })
                });
                for channel in 0..3 {
                    let delta =
                        actual[header + position + channel].abs_diff(pixels[position + channel]);
                    assert!(
                        delta <= if flat { 0 } else { 5 },
                        "{x},{y} channel {channel}: delta {delta}: {source}"
                    );
                }
            }
        }
    }
}
#[test]
fn clipping_groups_intersects_with_outer_clip_and_restores_later_paint() {
    let actual = render(
        r##"<svg width="100" height="80"><defs><clipPath id="outer"><rect x="20" y="10" width="50" height="50"/></clipPath><clipPath id="inner"><rect x="30" y="0" width="80" height="40"/></clipPath></defs><rect width="100%" height="100%" fill="white"/><g clip-path="url(#outer)"><g clip-path="url('#inner')"><rect width="100%" height="100%" fill="red"/></g></g><rect x="80" y="60" width="10" height="10" fill="blue"/></svg>"##,
    );
    let expected = render(
        r#"<svg width="100" height="80"><rect width="100%" height="100%" fill="white"/><rect x="30" y="10" width="40" height="30" fill="red"/><rect x="80" y="60" width="10" height="10" fill="blue"/></svg>"#,
    );
    assert_eq!(actual, expected);
}
#[test]
fn clip_rules_and_transforms_are_independent_of_paint_styles() {
    let actual = render(
        r##"<svg width="100" height="80"><defs><clipPath id="hole" transform="translate(10 10)" clip-rule="evenodd"><path d="M0 0H60V60H0Z M20 20H40V40H20Z" fill="none" stroke="none"/></clipPath></defs><rect width="100%" height="100%" fill="white"/><rect width="100%" height="100%" fill="red" clip-path="url(#hole)"/><rect x="80" y="60" width="10" height="10" fill="blue"/></svg>"##,
    );
    let expected = render(
        r#"<svg width="100" height="80"><rect width="100%" height="100%" fill="white"/><path d="M10 10H70V70H10Z M30 30H50V50H30Z" fill="red" fill-rule="evenodd"/><rect x="80" y="60" width="10" height="10" fill="blue"/></svg>"#,
    );
    assert_eq!(actual, expected);
}
#[test]
fn empty_and_hidden_clip_shapes_paint_nothing() {
    for child in [
        "",
        r#"<rect width="100%" height="100%" display="none"/>"#,
        r#"<rect width="100%" height="100%" visibility="hidden"/>"#,
        r#"<rect width="0" height="10"/>"#,
    ] {
        let actual = render(&format!(
            r##"<svg width="20" height="20"><defs><clipPath id="clip">{child}</clipPath></defs><rect width="20" height="20" fill="white"/><rect width="20" height="20" fill="red" clip-path="url(#clip)"/></svg>"##
        ));
        assert_eq!(
            actual,
            render(
                r#"<svg width="20" height="20"><rect width="20" height="20" fill="white"/></svg>"#
            )
        );
    }
}

#[test]
fn invalid_clip_references_are_bounded_and_preserve_the_destination() {
    let fs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (definition, clip) in [
        ("", "url(#missing)"),
        (r#"<rect id="clip" width="10" height="10"/>"#, "url(#clip)"),
        (
            r##"<clipPath id="clip"><use href="#missing"/></clipPath>"##,
            "url(#clip)",
        ),
        (
            r##"<use id="loop" href="#loop"/><clipPath id="clip"><use href="#loop"/></clipPath>"##,
            "url(#clip)",
        ),
        (
            r##"<use id="a" href="#b"/><use id="b" href="#a"/><clipPath id="clip"><use href="#a"/></clipPath>"##,
            "url(#clip)",
        ),
        ("", "url(https://invalid.example/clip.svg#shape)"),
        ("", "url('#broken)"),
        (
            r#"<clipPath id="clip" clipPathUnits="objectBoundingBox"><rect width="1" height="1"/></clipPath>"#,
            "url(#clip)",
        ),
        (
            r#"<clipPath id="clip"><rect width="10" height="10"/><circle cx="10" cy="10" r="5"/></clipPath>"#,
            "url(#clip)",
        ),
        (
            r##"<clipPath id="clip" clip-path="url(#clip)"><rect width="10" height="10"/></clipPath>"##,
            "url(#clip)",
        ),
        (
            r#"<clipPath id="clip"><text x="1" y="10">A</text></clipPath>"#,
            "url(#clip)",
        ),
    ] {
        run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.svg", format!(r#"<svg width="20" height="20"><defs>{definition}</defs><rect width="20" height="20" clip-path="{clip}"/></svg>"#).as_bytes(), &Default::default())).unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.pdf",
            b"original",
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("rsvg-convert -f pdf in.svg -o out.pdf").unwrap();
        assert_ne!(result.exit_code, 0, "{definition}: {clip}");
        assert!(!result.stderr.is_empty());
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"original"
        );
    }
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_memory_bytes: 4096,
        ..Default::default()
    });
    let repeats = r##"<rect width="20" height="20" clip-path="url(#clip)"/>"##.repeat(20);
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.svg", format!(r#"<svg width="20" height="20"><defs><clipPath id="clip"><rect width="10" height="10"/></clipPath></defs>{repeats}</svg>"#).as_bytes(), &Default::default())).unwrap();
    let result = shell.exec("rsvg-convert -f pdf in.svg -o out.pdf").unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(result.stderr.contains("limit"), "{}", result.stderr);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
        b"original"
    );
}

#[test]
fn clip_use_prefers_href_over_the_legacy_xlink_attribute() {
    for attributes in [
        r##"href="#good" xlink:href="#bad""##,
        r##"xlink:href="#bad" href="#good""##,
    ] {
        let source = format!(
            r##"<svg xmlns:xlink="http://www.w3.org/1999/xlink" width="20" height="20"><defs><rect id="good" x="5" y="5" width="10" height="10"/><rect id="bad" width="2" height="2"/><clipPath id="clip"><use {attributes}/></clipPath></defs><rect width="20" height="20" fill="white"/><rect width="20" height="20" fill="red" clip-path="url(#clip)"/></svg>"##
        );
        let expected = r#"<svg width="20" height="20"><rect width="20" height="20" fill="white"/><rect x="5" y="5" width="10" height="10" fill="red"/></svg>"#;
        assert!(render(&source) == render(expected), "{attributes}");
    }
}
