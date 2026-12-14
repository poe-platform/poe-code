use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;
fn render(body: &str) -> Vec<[u8; 4]> {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        format!(r#"<svg width="100" height="80">{body}</svg>"#).as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let mut sh = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let r = sh.exec("rsvg-convert -f png in.svg -o out.png").unwrap();
    assert_eq!((r.exit_code, r.stderr.as_str()), (0, ""));
    terminal_png_rust::png::decode(
        &run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
        1024 * 1024,
    )
    .unwrap()
    .pixels
}
#[test]
fn user_space_masks_cut_holes_and_restore_following_content() {
    let p = render(
        r##"<defs><mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="80"><rect width="100" height="80" fill="white"/><rect x="20" y="10" width="30" height="40" fill="black"/></mask></defs><rect width="100" height="80" fill="red" mask="url(#m)"/><rect x="20" y="60" width="10" height="10" fill="blue"/>"##,
    );
    assert_eq!(p[20 * 100 + 10], [255, 0, 0, 255]);
    assert_eq!(p[20 * 100 + 30][3], 0);
    assert_eq!(p[65 * 100 + 25], [0, 0, 255, 255]);
}
#[test]
fn default_bbox_masks_and_content_units_track_target_geometry() {
    let p = render(
        r##"<defs><mask id="m" maskContentUnits="objectBoundingBox"><rect width=".5" height="1" fill="white"/></mask></defs><rect x="20" y="10" width="60" height="40" fill="red" mask="url(#m)"/>"##,
    );
    assert_eq!(p[30 * 100 + 30], [255, 0, 0, 255]);
    assert_eq!(p[30 * 100 + 65][3], 0);
}
#[test]
fn mask_luminance_uses_svg_weights_and_alpha_masks_ignore_colors() {
    for (kind, alpha) in [("luminance", 54), ("alpha", 255)] {
        let p = render(&format!(
            r##"<defs><mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="80" style="mask-type:{kind}"><rect width="100" height="80" fill="red"/></mask></defs><rect width="100" height="80" fill="blue" mask="url(#m)"/>"##
        ));
        assert_eq!(p[20 * 100 + 20], [0, 0, 255, alpha]);
    }
}
#[test]
fn masked_groups_apply_the_mask_once_to_overlapping_children() {
    let p = render(
        r##"<defs><mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="80"><rect width="100" height="80" fill="#808080"/></mask></defs><g mask="url(#m)"><rect width="70" height="80" fill="red"/><rect x="30" width="70" height="80" fill="blue"/></g>"##,
    );
    assert_eq!(p[20 * 100 + 10], [255, 0, 0, 128]);
    assert_eq!(p[20 * 100 + 50], [0, 0, 255, 128]);
    assert_eq!(p[20 * 100 + 90], [0, 0, 255, 128]);
}
#[test]
fn nested_masks_keep_their_intersection() {
    let p = render(
        r##"<defs><mask id="left" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="80"><rect width="60" height="80" fill="white"/></mask><mask id="top" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="80"><rect width="100" height="40" fill="white"/></mask></defs><g mask="url(#left)"><rect width="100" height="80" fill="red" mask="url(#top)"/></g>"##,
    );
    assert_eq!(p[20 * 100 + 20], [255, 0, 0, 255]);
    assert_eq!(p[60 * 100 + 20][3], 0);
    assert_eq!(p[20 * 100 + 80][3], 0);
}

#[test]
fn flood_filters_follow_referenced_text_geometry() {
    let p = render(
        r##"<defs><text id="label" x="10" y="30" font-family="monospace" font-size="20">ABC</text><filter id="f" x="0" y="0" width="1" height="1"><feFlood flood-color="blue"/></filter></defs><use href="#label" filter="url(#f)"/>"##,
    );
    assert_eq!(p[20 * 100 + 12], [0, 0, 255, 255]);
    assert_eq!(p[20 * 100 + 44], [0, 0, 255, 255]);
    assert_eq!(p[20 * 100 + 50][3], 0);
}
#[test]
fn captured_spreadsheet_gridlines_disappear_only_beneath_spilled_text() {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/region.svg",
        include_bytes!("../fixtures/spreadsheet-print-mask-region.svg"),
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/page.svg",
        include_bytes!("../fixtures/spreadsheet-print-masks.svg"),
        &Default::default(),
    ))
    .unwrap();
    let mut sh = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let r=sh.exec("rsvg-convert -f png region.svg -o region.png && rsvg-convert -f pdf page.svg -o page.pdf && pdftotext page.pdf -").unwrap();
    assert_eq!((r.exit_code, r.stderr.as_str()), (0, ""));
    assert!(
        r.stdout
            .contains("A long product description spills across empty cells"),
        "{}",
        r.stdout
    );
    let image = terminal_png_rust::png::decode(
        &run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/region.png",
            &Default::default(),
        ))
        .unwrap(),
        1024 * 1024,
    )
    .unwrap();
    for x in [89, 90] {
        assert_eq!(
            image.pixels[5 * image.width + x],
            [255, 255, 255, 255],
            "{x},5"
        );
    }
    assert!(
        [89, 90]
            .iter()
            .any(|&x| image.pixels[80 * image.width + x][0] < 250)
    );
}

#[test]
fn original_resvg_mask_units_clipping_empty_targets_and_transforms() {
    for (source, inside, outside) in [
        (
            include_str!("../fixtures/resvg-masks/maskContentUnits=objectBoundingBox.svg"),
            Some((50, 40, [0, 128, 0, 128])),
            (15, 40),
        ),
        (
            include_str!("../fixtures/resvg-masks/with-clip-path.svg"),
            Some((50, 40, [0, 128, 0, 128])),
            (20, 40),
        ),
        (
            include_str!("../fixtures/resvg-masks/no-children.svg"),
            None,
            (50, 40),
        ),
        (
            include_str!("../fixtures/resvg-masks/on-a-horizontal-line.svg"),
            None,
            (50, 40),
        ),
    ] {
        let p = render(source);
        if let Some((x, y, value)) = inside {
            assert_eq!(p[y * 100 + x], value, "{source}");
        }
        assert_eq!(p[outside.1 * 100 + outside.0][3], 0, "{source}");
    }
    let source = include_str!("../fixtures/resvg-masks/on-group-with-transform.svg");
    let reference = source
        .replace("mask=\"url(#mask1)\"", "")
        .replace("width=\"50\" height=\"100\"", "width=\"50\" height=\"50\"");
    let actual = render(source);
    let expected = render(&reference);
    // Browser rasterizers also multiply coverage at coincident transformed
    // mask edges. Check solid interiors exactly; edge antialiasing may differ.
    for y in 1..79 {
        for x in 1..99 {
            let i = y * 100 + x;
            if (y - 1..=y + 1)
                .all(|yy| (x - 1..=x + 1).all(|xx| expected[yy * 100 + xx] == expected[i]))
            {
                assert_eq!(actual[i], expected[i], "{x},{y}");
            }
        }
    }
}
#[test]
fn bbox_content_percentages_keep_the_viewport_and_cubic_bounds_are_exact() {
    // resvg and browsers resolve child percentages against the SVG viewport
    // before applying the mask's object-bounding-box transform.
    for (width, outside) in [("50%", [255, 0, 0, 255]), (".5%", [0, 0, 0, 0])] {
        let p = render(&format!(
            r##"<defs><mask id="m" maskContentUnits="objectBoundingBox"><rect width="{width}" height="100%" fill="white"/></mask></defs><rect x="20" y="10" width="60" height="40" fill="red" mask="url(#m)"/>"##,
        ));
        assert_eq!(p[30 * 100 + 30], [255, 0, 0, 255]);
        assert_eq!(p[30 * 100 + 65], outside);
    }
    let p = render(
        r##"<defs><mask id="m" maskContentUnits="objectBoundingBox"><rect width="1" height=".5" fill="white"/></mask></defs><path d="M10 0C10 100 90 100 90 0Z" fill="red" mask="url(#m)"/>"##,
    );
    assert_eq!(p[30 * 100 + 50], [255, 0, 0, 255]);
    assert_eq!(p[45 * 100 + 50][3], 0);
}
#[test]
fn embedded_raster_masks_keep_color_luminance_and_alpha() {
    let png = terminal_png_rust::png::encode(2, 1, &[255, 0, 0, 255, 0, 255, 0, 128]).unwrap();
    let data = safe_bash_rust::commands::archive::base64_encode(&png);
    for (kind, values) in [("luminance", [54, 92]), ("alpha", [255, 128])] {
        let p = render(&format!(
            r##"<defs><mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="80" mask-type="{kind}"><image width="100" height="80" preserveAspectRatio="none" href="data:image/png;base64,{data}"/></mask></defs><rect width="100" height="80" fill="blue" mask="url(#m)"/>"##
        ));
        for (x, alpha) in [(5, values[0]), (95, values[1])] {
            assert!(
                p[40 * 100 + x][3].abs_diff(alpha) <= 1,
                "{kind} {x}: {:?}",
                p[40 * 100 + x]
            );
        }
    }
}
#[test]
fn cyclic_or_invalid_masks_preserve_existing_exports() {
    let fs = Arc::new(MemoryVfs::new());
    let mut sh = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for body in [
        r##"<mask id="m"><rect width="100" height="80" mask="url(#m)"/></mask><rect width="100" height="80" mask="url(#m)"/>"##,
        r##"<rect width="100" height="80" mask="url(https://example.test/mask.svg#m)"/>"##,
        r##"<mask id="m" width="-1"/><rect width="100" height="80" mask="url(#m)"/>"##,
        r##"<mask id="m" color-interpolation="linearRGB"><rect width="100" height="80" fill="red"/></mask><rect width="100" height="80" mask="url(#m)"/>"##,
        r##"<filter id="f"><feGaussianBlur stdDeviation="NaN"/></filter><rect width="100" height="80" filter="url(#f)"/>"##,
        r##"<filter id="f"><feFlood/></filter><rect width="100" height="80" filter="url(#f)" opacity="NaN"/>"##,
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.svg",
            format!("<svg width=\"100\" height=\"80\">{body}</svg>").as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/output",
            b"original",
            &Default::default(),
        ))
        .unwrap();
        let r = sh.exec("rsvg-convert -f pdf in.svg -o output").unwrap();
        assert_ne!(r.exit_code, 0, "{body}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/output", &Default::default())).unwrap(),
            b"original"
        );
    }
}

#[test]
fn auto_sized_image_targets_retain_their_intrinsic_mask_bounds() {
    let png = terminal_png_rust::png::encode(2, 1, &[255, 0, 0, 255, 255, 0, 0, 255]).unwrap();
    let data = safe_bash_rust::commands::archive::base64_encode(&png);
    let p = render(&format!(
        r##"<mask id="m" maskContentUnits="objectBoundingBox"><rect width="1" height="1" fill="white"/></mask><image x="20" y="10" href="data:image/png;base64,{data}" mask="url(#m)"/>"##
    ));
    assert_eq!(p[10 * 100 + 20], [255, 0, 0, 255]);
}

#[test]
fn flood_output_keeps_the_targets_clip() {
    let p = render(
        r##"<defs><clipPath id="c"><rect x="20" y="10" width="20" height="30"/></clipPath><filter id="f" x="0" y="0" width="1" height="1"><feFlood flood-color="red"/></filter></defs><rect width="100" height="80" clip-path="url(#c)" filter="url(#f)"/>"##,
    );
    assert_eq!(p[20 * 100 + 30], [255, 0, 0, 255]);
    assert_eq!(p[20 * 100 + 60][3], 0);
}

#[test]
fn excessive_acyclic_mask_nesting_is_bounded() {
    let fs = Arc::new(MemoryVfs::new());
    let mut body = String::new();
    for i in 0..40 {
        body.push_str(&format!(r##"<mask id="m{i}"><rect width="100" height="80" fill="white" mask="url(#m{})"/></mask>"##,i+1));
    }
    body.push_str(r##"<mask id="m40"><rect width="100" height="80" fill="white"/></mask><rect width="100" height="80" mask="url(#m0)"/>"##);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        format!("<svg width=\"100\" height=\"80\">{body}</svg>").as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/output",
        b"original",
        &Default::default(),
    ))
    .unwrap();
    let mut sh = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let r = sh.exec("rsvg-convert -f pdf in.svg -o output").unwrap();
    assert_ne!(r.exit_code, 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/output", &Default::default())).unwrap(),
        b"original"
    );
}
