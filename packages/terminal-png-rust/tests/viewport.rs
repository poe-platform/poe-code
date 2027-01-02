use terminal_png_rust::raster::render;

#[test]
fn nested_viewports_match_recorded_pixel_regions() {
    // Librsvg 2.58.0 at zoom 4: the red region is solid and the remainder
    // transparent. Keep the recorded geometry in memory, without a native tool.
    for (body, region) in [
        (
            "<svg x='4' y='4' width='4' height='4'><rect x='1' y='1' width='4' height='4' fill='#ff0000'/></svg>",
            [20, 20, 32, 32],
        ),
        (
            "<svg x='4' y='4' width='4' height='4'><rect width='2' height='2' fill='#ff0000'/></svg>",
            [16, 16, 24, 24],
        ),
        (
            "<svg width='4' height='4'><rect x='1' y='1' width='4' height='4' fill='#ff0000'/></svg>",
            [4, 4, 16, 16],
        ),
        (
            "<g transform='translate(4,4)'><rect width='2' height='2' fill='#ff0000'/></g>",
            [16, 16, 24, 24],
        ),
    ] {
        let image = render(&format!("<svg width='8' height='8'>{body}</svg>")).unwrap();
        assert_eq!((image.width, image.height), (32, 32));
        for (i, pixel) in image.rgba.as_chunks::<4>().0.iter().enumerate() {
            let (x, y) = (i % 32, i / 32);
            let expected =
                if (region[0]..region[2]).contains(&x) && (region[1]..region[3]).contains(&y) {
                    [255, 0, 0, 255]
                } else {
                    [0; 4]
                };
            assert_eq!(*pixel, expected, "{body}, pixel ({x}, {y})");
        }
    }
}

#[test]
fn viewport_clips_are_scoped_and_preserve_group_opacity() {
    let image = render("<svg width='8' height='8'><svg x='4' y='4' width='2' height='2' opacity='.5'><rect width='4' height='4' fill='red'/><rect width='4' height='4' fill='red'/></svg><rect width='2' height='2' fill='blue'/><svg x='2' width='2' height='2' display='none'><rect width='8' height='8' fill='red'/></svg></svg>").unwrap();
    for (i, pixel) in image.rgba.as_chunks::<4>().0.iter().enumerate() {
        let (x, y) = (i % 32, i / 32);
        let expected = if x < 8 && y < 8 {
            [0, 0, 255, 255]
        } else if (16..24).contains(&x) && (16..24).contains(&y) {
            [255, 0, 0, 128]
        } else {
            [0; 4]
        };
        assert_eq!(*pixel, expected, "pixel ({x}, {y})");
    }
}

#[test]
fn root_and_nested_viewports_preserve_visibility_overrides_and_display() {
    for (property, color) in [
        ("visibility='hidden'", [255, 0, 0, 255]),
        ("display='none'", [0; 4]),
    ] {
        for (root, nested) in [(property, ""), ("", property)] {
            let image = render(&format!("<svg width='8' height='8' {root}><svg x='4' y='4' width='2' height='2' {nested}><rect width='8' height='8' visibility='visible' fill='red'/></svg></svg>")).unwrap();
            for (i, pixel) in image.rgba.as_chunks::<4>().0.iter().enumerate() {
                let expected = if (16..24).contains(&(i % 32)) && (16..24).contains(&(i / 32)) {
                    color
                } else {
                    [0; 4]
                };
                assert_eq!(*pixel, expected, "root={root}, nested={nested}, pixel {i}");
            }
        }
    }
}

#[test]
fn viewport_geometry_matches_equivalent_shapes() {
    for (body, expected) in [
        // Intersect both ancestor viewports, including a negative child origin.
        (
            "<svg x='2' y='2' width='3' height='3'><svg x='-1' y='1' width='3' height='4'><rect width='8' height='8'/></svg></svg>",
            "<rect x='2' y='3' width='2' height='2'/>",
        ),
        // Transform the viewport together with its contents, including shear.
        (
            "<g transform='matrix(1,0,0.5,1,0,0)'><svg x='1' y='1' width='2' height='3'><rect width='8' height='8'/></svg></g>",
            "<polygon points='1.5,1 3.5,1 5,4 3,4'/>",
        ),
        (
            "<svg transform='matrix(0,1,-1,0,8,0)' x='1' y='2' width='3' height='2'><rect width='8' height='8'/></svg>",
            "<rect x='4' y='1' width='2' height='3'/>",
        ),
        // Keep subpixel clip coverage and the placement of the drawn shape.
        (
            "<svg x='1.1' y='1.1' width='2.2' height='2.2'><rect x='-1' y='-1' width='8' height='8'/></svg>",
            "<rect x='1.1' y='1.1' width='2.2' height='2.2'/>",
        ),
        // Percentages and omitted dimensions use the enclosing viewport.
        (
            "<svg x='50%' y='25%' width='25%' height='50%'><svg><rect width='8' height='8'/></svg></svg>",
            "<rect x='4' y='2' width='2' height='4'/>",
        ),
        // Establish viewBox coordinates after placing the viewport clip.
        (
            "<svg x='2' y='1' width='4' height='6' viewBox='1 1 2 2'><rect x='1' y='1' width='2' height='2'/></svg>",
            "<rect x='2' y='2' width='4' height='4'/>",
        ),
        (
            "<svg x='2' y='1' width='4' height='6' viewBox='1 1 2 2' preserveAspectRatio='none'><rect width='8' height='8'/></svg>",
            "<rect x='2' y='1' width='4' height='6'/>",
        ),
        (
            "<svg x='2' y='1' width='4' height='6' viewBox='0 0 4 4' preserveAspectRatio='xMinYMin slice'><rect width='2' height='2'/></svg>",
            "<rect x='2' y='1' width='3' height='3'/>",
        ),
        // Overflow is local to each viewport; inline style overrides attributes.
        (
            "<svg x='1' y='1' width='2' height='2' overflow='hidden' style='overflow:visible'><rect width='4' height='4'/></svg>",
            "<rect x='1' y='1' width='4' height='4'/>",
        ),
        (
            "<svg x='1' y='1' width='2' height='2' overflow='visible'><svg width='2' height='2'><rect width='4' height='4'/></svg></svg>",
            "<rect x='1' y='1' width='2' height='2'/>",
        ),
        (
            "<svg x='1' y='1' width='2' height='2'><svg overflow='visible'><rect width='4' height='4'/></svg></svg>",
            "<rect x='1' y='1' width='2' height='2'/>",
        ),
    ] {
        let actual = render(&format!("<svg width='8' height='8'>{body}</svg>")).unwrap();
        let expected = render(&format!("<svg width='8' height='8'>{expected}</svg>")).unwrap();
        assert_eq!(actual.rgba, expected.rgba, "{body}");
    }
}

#[test]
fn viewport_clips_text_and_preserves_root_view_box() {
    let text = "<text x='0' y='6' font-size='6' fill='red'>OO</text>";
    let full = render(&format!("<svg width='8' height='8'>{text}</svg>")).unwrap();
    let clipped = render(&format!("<svg width='8' height='8' viewBox='0 0 4 4'><svg width='2' height='2' viewBox='0 0 4 4'>{text}</svg></svg>")).unwrap();
    assert!(clipped.rgba.as_chunks::<4>().0.iter().any(|p| p[3] > 0));
    for (i, pixel) in clipped.rgba.as_chunks::<4>().0.iter().enumerate() {
        let expected = if i % 32 < 16 && i / 32 < 16 {
            &full.rgba[i * 4..i * 4 + 4]
        } else {
            &[0; 4]
        };
        assert_eq!(*pixel, expected, "pixel {i}");
    }
}

#[test]
fn viewport_dimensions_remain_bounded_and_invalid_geometry_is_explicit() {
    for attributes in ["width='0'", "height='0'", "transform='scale(0)'"] {
        let image = render(&format!(
            "<svg width='8' height='8'><svg {attributes}><rect width='8' height='8'/></svg></svg>"
        ))
        .unwrap();
        assert!(image.rgba.iter().all(|v| *v == 0));
    }
    // A large child viewport does not allocate a child-sized canvas.
    let image = render("<svg width='1' height='1'><svg width='1e12' height='1e12'><rect width='1' height='1'/></svg></svg>").unwrap();
    assert_eq!(image.rgba, [0, 0, 0, 255].repeat(16));
    for attributes in [
        "width='-1'",
        "height='NaN'",
        "x='1em'",
        "transform='scale(1e308)' width='8'",
        "viewBox='0 0 0 4'",
        "viewBox='0 0 4 4' preserveAspectRatio='xMinYMin invalid'",
        "overflow='unsupported'",
    ] {
        let result = render(&format!(
            "<svg width='8' height='8'><svg {attributes}><rect width='8' height='8'/></svg></svg>"
        ));
        assert!(result.is_err(), "{attributes}");
    }
    let nested = format!(
        "<svg width='1' height='1'>{}<rect width='1' height='1'/>{}</svg>",
        "<svg>".repeat(62),
        "</svg>".repeat(62)
    );
    assert_eq!(render(&nested).unwrap().rgba, [0, 0, 0, 255].repeat(16));
    let over_depth = nested.replace(
        "<rect width='1' height='1'/>",
        "<svg><svg><svg/></svg></svg>",
    );
    assert_eq!(
        render(&over_depth).err(),
        Some("SVG exceeds XML complexity budget")
    );
}
