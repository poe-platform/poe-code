use safe_bash_rust::vfs::fuse_runtime::*;
// The percentage regression adapts librsvg's bug788-inner-svg-viewbox.svg at
// a6ab2529560de5e17551a9ca3ed9e8a9b9bc9a2e (LGPL-2.1-or-later).
// Copyright the librsvg contributors; see fixtures/LICENSE.librsvg.
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn rendered(source: &str, width: usize, height: usize) -> Vec<u8> {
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
    for command in [
        "rsvg-convert -f pdf in.svg -o out.pdf",
        "pdftoppm -r 96 -singlefile out.pdf out",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{command}"
        );
    }
    let ppm =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.ppm", &Default::default())).unwrap();
    ppm.strip_prefix(format!("P6\n{width} {height}\n255\n").as_bytes())
        .unwrap()
        .to_vec()
}
fn pixel(pixels: &[u8], width: usize, x: usize, y: usize) -> &[u8] {
    &pixels[(y * width + x) * 3..(y * width + x + 1) * 3]
}

#[test]
fn nested_svg_clips_its_viewport_and_restores_the_following_sibling() {
    let pixels = rendered(
        r#"<svg width="100" height="80"><rect width="100" height="80" fill="white"/><svg x="20" y="10" width="40" height="30" viewBox="0 0 20 10"><rect x="-50" y="-50" width="100" height="100" fill="red"/></svg><rect x="70" y="60" width="10" height="10" fill="blue"/></svg>"#,
        100,
        80,
    );
    for (x, y, color) in [
        (30, 20, [255, 0, 0]),
        (21, 11, [255, 0, 0]),
        (19, 20, [255, 255, 255]),
        (61, 20, [255, 255, 255]),
        (30, 9, [255, 255, 255]),
        (30, 41, [255, 255, 255]),
        (75, 65, [0, 0, 255]),
    ] {
        assert_eq!(pixel(&pixels, 100, x, y), color, "{x},{y}");
    }
}

#[test]
fn nested_percentages_use_the_new_viewport_without_a_viewbox() {
    // Geometry from librsvg bug788-inner-svg-viewbox.svg: nested viewports
    // without viewBox must establish their own percentage coordinate space.
    let pixels = rendered(
        r##"<svg width="164" height="62" viewBox="0 0 164 62"><rect width="164" height="62" fill="white"/><g transform="translate(72)"><g transform="translate(-148)"><svg height="45%" width="22px" x="100%" y="3.33%"><rect fill="#444444" height="100%" width="100%"/><rect fill="green" x="50%" y="72%" width="4px" height="4px"/></svg></g></g></svg>"##,
        164,
        62,
    );
    assert_eq!(pixel(&pixels, 164, 100, 24), [0, 128, 0]);
    assert_eq!(pixel(&pixels, 164, 90, 5), [68, 68, 68]);
    assert_eq!(pixel(&pixels, 164, 111, 24), [255, 255, 255]);
}

#[test]
fn root_and_nested_preserve_aspect_ratio_keep_alignment_and_nonzero_origins() {
    for (preserve, red, white) in [
        ("xMinYMin meet", (10, 10), (100, 10)),
        ("xMidYMid meet", (30, 10), (10, 10)),
        ("xMaxYMax meet", (100, 10), (10, 10)),
    ] {
        let pixels = rendered(
            &format!(
                r#"<svg width="120" height="80" viewBox="10 20 40 40" preserveAspectRatio="{preserve}"><rect x="10" y="20" width="40" height="40" fill="red"/></svg>"#
            ),
            120,
            80,
        );
        assert_eq!(pixel(&pixels, 120, red.0, red.1), [255, 0, 0], "{preserve}");
        assert_eq!(
            pixel(&pixels, 120, white.0, white.1),
            [255, 255, 255],
            "{preserve}"
        );
    }
    let pixels = rendered(
        r#"<svg width="120" height="80"><rect width="120" height="80" fill="white"/><svg x="10" y="10" width="100" height="60" viewBox="10 20 20 20" preserveAspectRatio="none"><rect x="10" y="20" width="10" height="20" fill="red"/><rect x="20" y="20" width="10" height="20" fill="blue"/></svg></svg>"#,
        120,
        80,
    );
    assert_eq!(pixel(&pixels, 120, 20, 20), [255, 0, 0]);
    assert_eq!(pixel(&pixels, 120, 100, 20), [0, 0, 255]);
    assert_eq!(pixel(&pixels, 120, 5, 20), [255, 255, 255]);
}

#[test]
fn slice_and_visible_overflow_follow_the_viewport_without_clipping_siblings() {
    let pixels = rendered(
        r#"<svg width="120" height="80"><rect width="120" height="80" fill="white"/><svg x="10" y="10" width="80" height="40" viewBox="0 0 20 20" preserveAspectRatio="xMaxYMax slice"><rect width="20" height="10" fill="red"/><rect y="10" width="20" height="10" fill="blue"/></svg><svg x="100" y="60" width="10" height="10" overflow="visible"><rect x="-5" y="-5" width="20" height="20" fill="green"/></svg></svg>"#,
        120,
        80,
    );
    assert_eq!(pixel(&pixels, 120, 20, 20), [0, 0, 255]);
    assert_eq!(pixel(&pixels, 120, 20, 5), [255, 255, 255]);
    assert_eq!(pixel(&pixels, 120, 96, 56), [0, 128, 0]);
    assert_eq!(pixel(&pixels, 120, 114, 74), [0, 128, 0]);
}

#[test]
fn zero_viewports_and_zero_viewboxes_do_not_render_their_children() {
    for attributes in [
        "width=\"0\"",
        "height=\"0\"",
        "viewBox=\"0 0 0 20\"",
        "viewBox=\"0 0 20 0\"",
    ] {
        let pixels = rendered(
            &format!(
                r#"<svg width="20" height="20"><rect width="20" height="20" fill="white"/><svg {attributes}><image/></svg><rect x="5" y="5" width="10" height="10" fill="blue"/></svg>"#
            ),
            20,
            20,
        );
        assert_eq!(pixel(&pixels, 20, 10, 10), [0, 0, 255], "{attributes}");
        assert_eq!(pixel(&pixels, 20, 1, 1), [255, 255, 255], "{attributes}");
    }
}

#[test]
fn invalid_or_overflowing_viewports_preserve_the_destination() {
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
        "width=\"-1\"",
        "width=\"1e308cm\"",
        "x=\"1e308cm\"",
        "width=\"NaN%\"",
        "viewBox=\"0 0 -1 10\"",
        "viewBox=\"0 0 1e-320 10\" preserveAspectRatio=\"none\"",
        "viewBox=\"0 0 10 10\" preserveAspectRatio=\"invalid\"",
        "viewBox=\"0 0 10 10\" preserveAspectRatio=\"xMidYMid other\"",
    ] {
        run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.svg", format!(r#"<svg width="20" height="20"><svg {attributes}><rect width="100%" height="100%"/></svg></svg>"#).as_bytes(), &Default::default())).unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.pdf",
            b"original",
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("rsvg-convert -f pdf in.svg -o out.pdf").unwrap();
        assert_ne!(result.exit_code, 0, "{attributes}: {}", result.stderr);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"original",
            "{attributes}"
        );
    }
}
