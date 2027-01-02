use svg_renderer_rust::{
    pdf,
    raster::{Image, Options, render},
};
fn pixel(image: &Image, x: usize, y: usize) -> [u8; 4] {
    image.rgba[(y * image.width as usize + x) * 4..][..4]
        .try_into()
        .unwrap()
}

#[test]
fn repeated_tiles_charge_their_visible_buffers_instead_of_the_full_canvas() {
    let source = "<svg width='512' height='512'><defs><pattern id='p' patternUnits='userSpaceOnUse' width='32' height='32'><rect width='32' height='32' fill='red'/></pattern></defs><rect width='512' height='512' fill='url(#p)'/></svg>";
    let image = render(source, Options::default()).unwrap();
    assert!(
        image
            .rgba
            .as_chunks::<4>()
            .0
            .iter()
            .all(|p| *p == [255, 0, 0, 255])
    );
    let options = Options {
        max_operations: 5_000_000,
        ..Options::default()
    };
    assert_eq!(render(source, options).unwrap().rgba, image.rgba);
    assert!(
        render(
            source,
            Options {
                max_operations: 500_000,
                ..Options::default()
            }
        )
        .is_err()
    );
}

#[test]
fn reused_tile_scratch_preserves_nested_patterns_images_and_isolated_children() {
    let nested = "<pattern id='q' patternUnits='userSpaceOnUse' width='2' height='2'><rect width='1' height='2' fill='yellow'/></pattern>";
    let children = "<rect width='8' height='8' fill='blue'/><g opacity='.5'><rect width='6' height='6' fill='red'/><rect x='2' y='2' width='4' height='4' fill='url(#q)'/></g><image x='4' y='4' width='8' height='8' href='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNg+M/wHwAEAQH/cetH5QAAAABJRU5ErkJggg=='/>";
    let source = format!(
        "<svg width='40' height='32'><defs>{nested}<pattern id='p' patternUnits='userSpaceOnUse' x='2' y='2' width='8' height='8'>{children}</pattern></defs><rect width='40' height='32' fill='white'/><rect x='2' y='2' width='32' height='24' fill='url(#p)' opacity='.8'/></svg>"
    );
    let mut expanded = format!(
        "<svg width='40' height='32'><defs>{nested}</defs><rect width='40' height='32' fill='white'/><g opacity='.8'>"
    );
    for row in 0..3 {
        for col in 0..4 {
            expanded.push_str(&format!(
                "<svg x='{}' y='{}' width='8' height='8'>{children}</svg>",
                2 + col * 8,
                2 + row * 8
            ));
        }
    }
    expanded.push_str("</g></svg>");
    for scale in [1., 1.5] {
        let options = Options {
            scale,
            ..Options::default()
        };
        let actual = render(&source, options).unwrap();
        let expected = render(
            &expanded,
            Options {
                scale,
                ..Options::default()
            },
        )
        .unwrap();
        for (i, (a, b)) in actual
            .rgba
            .as_chunks::<4>()
            .0
            .iter()
            .zip(expected.rgba.as_chunks::<4>().0)
            .enumerate()
        {
            assert_eq!(a, b, "scale {scale}, pixel {i}");
        }
    }
}

#[test]
fn user_space_patterns_repeat_and_clip_their_children() {
    let source = "<svg width='18' height='12'><defs><pattern id='p' patternUnits='userSpaceOnUse' width='4' height='4'><rect width='2' height='8' fill='red'/><rect x='2' width='2' height='4' fill='blue'/></pattern></defs><rect x='1' y='1' width='16' height='10' fill='url(#p)'/></svg>";
    let image = render(source, Options::default()).unwrap();
    for (x, y, color) in [
        (0, 0, [0; 4]),
        (1, 1, [255, 0, 0, 255]),
        (2, 1, [0, 0, 255, 255]),
        (5, 5, [255, 0, 0, 255]),
        (6, 9, [0, 0, 255, 255]),
        (17, 5, [0; 4]),
    ] {
        assert_eq!(pixel(&image, x, y), color);
    }
    let bytes = pdf::render(source, Options::default(), 100_000).unwrap();
    let pdf = String::from_utf8_lossy(&bytes);
    assert!(!pdf.contains("/Subtype /Image"));
}

#[test]
fn object_bbox_patterns_share_definitions_and_slice_a_square_gradient() {
    let source = "<svg width='100' height='60'><defs><radialGradient id='g'><stop offset='0' stop-color='red'/><stop offset='1' stop-color='blue'/></radialGradient><pattern id='p' width='100%' height='100%' viewBox='0 0 1 1' preserveAspectRatio='xMidYMid slice'><rect width='1' height='1' fill='url(#g)'/></pattern></defs><rect x='10' y='10' width='80' height='20' fill='url(#p)'/><rect x='10' y='35' width='20' height='20' fill='url(#p)'/></svg>";
    let image = render(source, Options::default()).unwrap();
    // In the wide rect both axes keep the 40-unit radius. The second use has radius 10.
    for (x, y, expected) in [
        (50, 20, [250, 0, 5, 255]),
        (50, 10, [194, 0, 61, 255]),
        (20, 45, [237, 0, 18, 255]),
        (20, 35, [12, 0, 243, 255]),
    ] {
        let actual = pixel(&image, x, y);
        for (a, b) in actual.into_iter().zip(expected) {
            assert!((i32::from(a) - b).abs() <= 2, "{x},{y}: {actual:?}");
        }
    }
    let bytes = pdf::render(source, Options::default(), 100_000).unwrap();
    let pdf = String::from_utf8_lossy(&bytes);
    assert!(pdf.contains("/ShadingType 3"));
    assert!(!pdf.contains("/Subtype /Image"));
}

#[test]
fn pattern_work_and_recursion_are_bounded() {
    for source in [
        "<svg width='10' height='10'><defs><pattern id='p' patternUnits='userSpaceOnUse' width='0.0000000001' height='0.0000000001'><rect width='1' height='1'/></pattern></defs><rect width='10' height='10' fill='url(#p)'/></svg>",
        "<svg width='10' height='10'><defs><pattern id='p' width='1' height='1' viewBox='0 0 1 1'><rect width='1' height='1' fill='url(#p)'/></pattern></defs><rect width='10' height='10' fill='url(#p)'/></svg>",
    ] {
        assert!(
            render(
                source,
                Options {
                    max_operations: 1000,
                    ..Options::default()
                }
            )
            .is_err()
        );
        assert!(
            pdf::render(
                source,
                Options {
                    max_operations: 1000,
                    ..Options::default()
                },
                100_000
            )
            .is_err()
        );
    }
}

#[test]
fn recorded_browser_pattern_coordinates_and_stroke_clipping() {
    {
        let source = r#"<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><defs><pattern id="p" patternUnits="userSpaceOnUse" x="2" y="2" width="8" height="8"><rect x="2" y="2" width="4" height="8" fill="red"/></pattern></defs><rect x="8" y="8" width="24" height="24" fill="url(#p)"/></svg>"#;
        let image = render(source, Options::default()).unwrap();
        assert_eq!(pixel(&image, 8, 8), [0, 0, 0, 0], "origin at [8, 8]");
        assert_eq!(pixel(&image, 10, 10), [0, 0, 0, 0], "origin at [10, 10]");
        assert_eq!(
            pixel(&image, 12, 12),
            [255, 0, 0, 255],
            "origin at [12, 12]"
        );
        assert_eq!(pixel(&image, 16, 16), [0, 0, 0, 0], "origin at [16, 16]");
        assert_eq!(
            pixel(&image, 20, 20),
            [255, 0, 0, 255],
            "origin at [20, 20]"
        );
        assert_eq!(pixel(&image, 24, 24), [0, 0, 0, 0], "origin at [24, 24]");
        assert_eq!(
            pixel(&image, 28, 28),
            [255, 0, 0, 255],
            "origin at [28, 28]"
        );
        assert_eq!(
            pixel(&image, 31, 31),
            [255, 0, 0, 255],
            "origin at [31, 31]"
        );
    }
    {
        let source = r#"<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><defs><pattern id="p" width="0.5" height="0.5" patternContentUnits="objectBoundingBox"><rect width="0.25" height="0.5" fill="red"/></pattern></defs><rect x="8" y="8" width="24" height="24" fill="url(#p)"/></svg>"#;
        let image = render(source, Options::default()).unwrap();
        assert_eq!(
            pixel(&image, 8, 8),
            [255, 0, 0, 255],
            "content bbox at [8, 8]"
        );
        assert_eq!(
            pixel(&image, 10, 10),
            [255, 0, 0, 255],
            "content bbox at [10, 10]"
        );
        assert_eq!(
            pixel(&image, 12, 12),
            [255, 0, 0, 255],
            "content bbox at [12, 12]"
        );
        assert_eq!(
            pixel(&image, 16, 16),
            [0, 0, 0, 0],
            "content bbox at [16, 16]"
        );
        assert_eq!(
            pixel(&image, 20, 20),
            [255, 0, 0, 255],
            "content bbox at [20, 20]"
        );
        assert_eq!(
            pixel(&image, 24, 24),
            [255, 0, 0, 255],
            "content bbox at [24, 24]"
        );
        assert_eq!(
            pixel(&image, 28, 28),
            [0, 0, 0, 0],
            "content bbox at [28, 28]"
        );
        assert_eq!(
            pixel(&image, 31, 31),
            [0, 0, 0, 0],
            "content bbox at [31, 31]"
        );
    }
    {
        let source = r#"<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><defs><pattern id="p" patternUnits="userSpaceOnUse" width="8" height="8" patternTransform="translate(2,2) rotate(90)"><rect width="4" height="8" fill="blue"/></pattern></defs><rect x="8" y="8" width="24" height="24" fill="url(#p)"/></svg>"#;
        let image = render(source, Options::default()).unwrap();
        assert_eq!(pixel(&image, 8, 8), [0, 0, 0, 0], "transform at [8, 8]");
        assert_eq!(
            pixel(&image, 10, 10),
            [0, 0, 255, 255],
            "transform at [10, 10]"
        );
        assert_eq!(
            pixel(&image, 12, 12),
            [0, 0, 255, 255],
            "transform at [12, 12]"
        );
        assert_eq!(pixel(&image, 16, 16), [0, 0, 0, 0], "transform at [16, 16]");
        assert_eq!(
            pixel(&image, 20, 20),
            [0, 0, 255, 255],
            "transform at [20, 20]"
        );
        assert_eq!(pixel(&image, 24, 24), [0, 0, 0, 0], "transform at [24, 24]");
        assert_eq!(
            pixel(&image, 28, 28),
            [0, 0, 255, 255],
            "transform at [28, 28]"
        );
        assert_eq!(pixel(&image, 31, 31), [0, 0, 0, 0], "transform at [31, 31]");
    }
    {
        let source = r#"<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><defs><pattern id="p" width="1" height="1" viewBox="0 0 4 2" preserveAspectRatio="xMaxYMin slice"><rect width="2" height="2" fill="red"/><rect x="2" width="2" height="2" fill="blue"/></pattern></defs><rect x="8" y="8" width="24" height="24" fill="url(#p)"/></svg>"#;
        let image = render(source, Options::default()).unwrap();
        assert_eq!(
            pixel(&image, 8, 8),
            [0, 0, 255, 255],
            "align slice at [8, 8]"
        );
        assert_eq!(
            pixel(&image, 10, 10),
            [0, 0, 255, 255],
            "align slice at [10, 10]"
        );
        assert_eq!(
            pixel(&image, 12, 12),
            [0, 0, 255, 255],
            "align slice at [12, 12]"
        );
        assert_eq!(
            pixel(&image, 16, 16),
            [0, 0, 255, 255],
            "align slice at [16, 16]"
        );
        assert_eq!(
            pixel(&image, 20, 20),
            [0, 0, 255, 255],
            "align slice at [20, 20]"
        );
        assert_eq!(
            pixel(&image, 24, 24),
            [0, 0, 255, 255],
            "align slice at [24, 24]"
        );
        assert_eq!(
            pixel(&image, 28, 28),
            [0, 0, 255, 255],
            "align slice at [28, 28]"
        );
        assert_eq!(
            pixel(&image, 31, 31),
            [0, 0, 255, 255],
            "align slice at [31, 31]"
        );
    }
    {
        let source = r#"<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><defs><pattern id="p" patternUnits="userSpaceOnUse" width="8" height="8"><rect width="8" height="8" fill="red"/></pattern></defs><path d="M4 4H36V36H4Z M12 12H28V28H12Z" fill-rule="evenodd" fill="url(#p)" opacity="0.5"/></svg>"#;
        let image = render(source, Options::default()).unwrap();
        assert_eq!(pixel(&image, 8, 8), [255, 0, 0, 128], "even odd at [8, 8]");
        assert_eq!(
            pixel(&image, 10, 10),
            [255, 0, 0, 128],
            "even odd at [10, 10]"
        );
        assert_eq!(pixel(&image, 12, 12), [0, 0, 0, 0], "even odd at [12, 12]");
        assert_eq!(pixel(&image, 16, 16), [0, 0, 0, 0], "even odd at [16, 16]");
        assert_eq!(pixel(&image, 20, 20), [0, 0, 0, 0], "even odd at [20, 20]");
        assert_eq!(pixel(&image, 24, 24), [0, 0, 0, 0], "even odd at [24, 24]");
        assert_eq!(
            pixel(&image, 28, 28),
            [255, 0, 0, 128],
            "even odd at [28, 28]"
        );
        assert_eq!(
            pixel(&image, 31, 31),
            [255, 0, 0, 128],
            "even odd at [31, 31]"
        );
    }
    {
        let source = r#"<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><defs><pattern id="p" width="1" height="1" viewBox="0 0 1 1"><rect width="0.5" height="1" fill="red"/><rect x="0.5" width="0.5" height="1" fill="blue"/></pattern></defs><rect x="8" y="12" width="24" height="16" fill="none" stroke="url(#p)" stroke-width="8"/></svg>"#;
        let image = render(source, Options::default()).unwrap();
        assert_eq!(pixel(&image, 6, 16), [0, 0, 0, 0], "stroke bbox at [6, 16]");
        assert_eq!(
            pixel(&image, 10, 16),
            [0, 0, 0, 0],
            "stroke bbox at [10, 16]"
        );
        assert_eq!(
            pixel(&image, 18, 10),
            [255, 0, 0, 255],
            "stroke bbox at [18, 10]"
        );
        assert_eq!(
            pixel(&image, 22, 10),
            [0, 0, 255, 255],
            "stroke bbox at [22, 10]"
        );
        assert_eq!(
            pixel(&image, 30, 16),
            [0, 0, 0, 0],
            "stroke bbox at [30, 16]"
        );
        assert_eq!(
            pixel(&image, 34, 16),
            [0, 0, 0, 0],
            "stroke bbox at [34, 16]"
        );
        assert_eq!(
            pixel(&image, 18, 30),
            [255, 0, 0, 255],
            "stroke bbox at [18, 30]"
        );
        assert_eq!(
            pixel(&image, 22, 30),
            [0, 0, 255, 255],
            "stroke bbox at [22, 30]"
        );
    }
}

#[test]
fn text_patterns_use_the_complete_text_box_across_glyphs_and_spans() {
    let fonts = [svg_renderer_rust::font::Font::new(include_bytes!(
        "fixtures/fonttools/TestTTF-Regular.ttf"
    ))
    .unwrap()];
    for (body, height) in [
        ("ABAB", 24),
        (
            "<tspan x='10'>ABAB</tspan><tspan x='10' dy='30'>AB</tspan>",
            54,
        ),
    ] {
        let source = |units: &str| {
            format!(
                "<svg width='80' height='80'><defs><pattern id='p' {units} viewBox='0 0 1 1' preserveAspectRatio='none'><rect width='.5' height='1' fill='red'/><rect x='.5' width='.5' height='1' fill='blue'/></pattern></defs><text x='10' y='30' font-family='TestTTF' font-size='24' fill='url(#p)'>{body}</text></svg>"
            )
        };
        // Recorded Chrome getBBox() with the supplied font: x10,y14,width43.203125.
        let expected = render(
            &source(&format!(
                "patternUnits='userSpaceOnUse' x='10' y='14' width='43.203125' height='{height}'"
            )),
            Options {
                fonts: &fonts,
                ..Options::default()
            },
        )
        .unwrap();
        let actual = render(
            &source("width='1' height='1'"),
            Options {
                fonts: &fonts,
                ..Options::default()
            },
        )
        .unwrap();
        assert_eq!(actual.rgba, expected.rgba, "{body}");
    }
}

#[test]
fn outside_radial_cones_remain_transparent() {
    let image=render(r#"<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><defs><radialGradient id="g" fx="0.25" fy="0.6" cx="0.7" cy="0.3" r="0.5"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></radialGradient></defs><rect width="100" height="100" fill="url(#g)"/></svg>"#,Options::default()).unwrap();
    assert_eq!(pixel(&image, 0, 0), [0, 0, 0, 0]);
    assert_eq!(pixel(&image, 0, 99), [0, 0, 0, 0]);
    assert_eq!(pixel(&image, 10, 50), [0, 0, 0, 0]);
    assert_eq!(pixel(&image, 20, 60), [0, 0, 0, 0]);
    assert_eq!(pixel(&image, 30, 50), [0, 0, 255, 255]);
    assert_eq!(pixel(&image, 70, 30), [0, 0, 255, 255]);
    assert_eq!(pixel(&image, 90, 90), [0, 0, 255, 255]);
}

#[test]
fn fractional_pattern_tiles_do_not_add_transparent_seams() {
    let image=render(r#"<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><defs><pattern id="p" patternUnits="userSpaceOnUse" width="4.5" height="4.5" patternTransform="rotate(15)"><rect width="4.5" height="4.5" fill="red"/></pattern></defs><rect width="20" height="20" fill="url(#p)"/></svg>"#,Options::default()).unwrap();
    assert_eq!(pixel(&image, 4, 4), [255, 0, 0, 255]);
    assert_eq!(pixel(&image, 8, 8), [255, 0, 0, 255]);
    assert_eq!(pixel(&image, 9, 9), [255, 0, 0, 255]);
    assert_eq!(pixel(&image, 12, 12), [255, 0, 0, 255]);
    assert_eq!(pixel(&image, 15, 15), [255, 0, 0, 255]);
}

#[test]
fn tiled_opacity_and_blend_are_applied_after_partition_composition() {
    let source = r#"<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><defs><pattern id="p" patternUnits="userSpaceOnUse" width="4.5" height="4.5" patternTransform="rotate(15)"><rect width="4.5" height="4.5" fill="red"/></pattern></defs><rect width="20" height="20" fill="blue"/><g opacity="0.5"><rect width="20" height="20" fill="url(#p)" style="mix-blend-mode:screen"/></g></svg>"#;
    let image = render(source, Options::default()).unwrap();
    assert!(
        pixel(&image, 4, 4)
            .into_iter()
            .zip([128, 0, 126, 255])
            .all(|(a, b)| a.abs_diff(b) <= 2)
    );
    assert!(
        pixel(&image, 8, 8)
            .into_iter()
            .zip([128, 0, 126, 255])
            .all(|(a, b)| a.abs_diff(b) <= 2)
    );
    assert!(
        pixel(&image, 9, 9)
            .into_iter()
            .zip([128, 0, 126, 255])
            .all(|(a, b)| a.abs_diff(b) <= 2)
    );
    assert!(
        pixel(&image, 12, 12)
            .into_iter()
            .zip([128, 0, 126, 255])
            .all(|(a, b)| a.abs_diff(b) <= 2)
    );
    assert!(
        pixel(&image, 15, 15)
            .into_iter()
            .zip([128, 0, 126, 255])
            .all(|(a, b)| a.abs_diff(b) <= 2)
    );
    let bytes = pdf::render(source, Options::default(), 100_000).unwrap();
    let text = String::from_utf8_lossy(&bytes);
    assert!(!text.contains("/Subtype /Image"));
    assert!(text.contains("/Screen"));
    let mut remaining = 1_000_000;
    svg_renderer_rust::raster::render_budgeted(source, Options::default(), &mut remaining).unwrap();
    let used = 1_000_000 - remaining;
    let mut remaining = used - 1;
    assert!(
        svg_renderer_rust::raster::render_budgeted(source, Options::default(), &mut remaining)
            .is_err()
    );
    assert_eq!(remaining, 0);
    let mut remaining = used;
    svg_renderer_rust::raster::render_budgeted(source, Options::default(), &mut remaining).unwrap();
    assert_eq!(remaining, 0);
    assert!(pdf::render(source, Options::default(), 100).is_err());
}

#[test]
fn curved_pattern_clips_charge_scan_work_without_per_pixel_edge_rescans() {
    let source = "<svg width='270' height='200'><defs><pattern id='p' width='1' height='1' viewBox='0 0 1 1'><rect width='1' height='1' fill='red'/></pattern></defs><path d='M20 20L80 70A8 8 0 1 1 70 82L10 32A8 8 0 1 1 20 20Z M140 40L220 60A8 8 0 1 1 216 76L136 56A8 8 0 1 1 140 40Z' fill='url(#p)' stroke='url(#p)' stroke-width='12'/></svg>";
    render(
        source,
        Options {
            max_operations: 10_000_000,
            ..Options::default()
        },
    )
    .unwrap();
}
