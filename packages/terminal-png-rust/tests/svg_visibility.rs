use terminal_png_rust::raster::render;

#[test]
fn visible_descendant_overrides_hidden_group() {
    // Recorded librsvg 2.58.0 output at 4x zoom: opaque red over all 32x32 pixels.
    for (group, child) in [
        ("visibility='hidden'", "visibility='visible'"),
        ("style='visibility:hidden'", "style='visibility:visible'"),
        ("visibility='collapse'", "visibility='visible'"),
        (
            "display='none' style='display:inline;visibility:hidden'",
            "visibility='visible'",
        ),
    ] {
        let image = render(&format!(
            "<svg xmlns='http://www.w3.org/2000/svg' width='8' height='8'>\
             <g {group}><rect width='8' height='8' fill='red' {child}/></g></svg>"
        ))
        .unwrap();
        assert_eq!((image.width, image.height), (32, 32));
        assert!(
            image
                .rgba
                .as_chunks::<4>()
                .0
                .iter()
                .all(|p| *p == [255, 0, 0, 255]),
            "{group}"
        );
    }
}

#[test]
fn hidden_and_display_none_controls_stay_transparent() {
    // Transparent black matches the recorded hidden-group and display-none controls.
    for (group, child) in [
        ("visibility='hidden'", ""),
        ("display='none'", "visibility='visible'"),
        (
            "display='none' visibility='visible'",
            "visibility='visible'",
        ),
        (
            "style='visibility:visible;display:none'",
            "style='display:inline;visibility:visible'",
        ),
        (
            "style='display:none;visibility:visible'",
            "visibility='visible'",
        ),
        ("", "display='none' visibility='visible'"),
    ] {
        let image = render(&format!(
            "<svg width='8' height='8'><g {group}>\
             <rect width='8' height='8' fill='red' {child}/></g></svg>"
        ))
        .unwrap();
        assert_eq!((image.width, image.height), (32, 32));
        assert!(
            image.rgba.as_chunks::<4>().0.iter().all(|p| *p == [0; 4]),
            "{group} / {child}"
        );
    }
}

#[test]
fn restored_visibility_keeps_group_opacity() {
    for (opacity, expected) in [("0", [0; 4]), ("0.5", [255, 0, 0, 128])] {
        let image = render(&format!(
            "<svg width='8' height='8'><g visibility='hidden' opacity='{opacity}'>\
             <rect width='8' height='8' fill='red' visibility='visible'/>\
             <rect width='8' height='8' fill='red' visibility='visible'/></g></svg>"
        ))
        .unwrap();
        assert!(
            image.rgba.as_chunks::<4>().0.iter().all(|p| *p == expected),
            "{opacity}"
        );
    }
}

#[test]
fn display_none_suppresses_text_descendants() {
    let image = render(
        "<svg width='8' height='8'><text display='none' y='7' font-size='8'>\
         <tspan visibility='visible'>M</tspan></text></svg>",
    )
    .unwrap();
    assert!(image.rgba.as_chunks::<4>().0.iter().all(|p| *p == [0; 4]));
}
