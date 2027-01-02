use svg_renderer_rust::raster::{Image, Options, render};

fn pixel(image: &Image, x: usize, y: usize) -> &[u8] {
    let at = (y * image.width as usize + x) * 4;
    &image.rgba[at..at + 4]
}

#[test]
fn explicit_scale_preserves_svg_units_and_limits() {
    let source = "<svg width='10' height='10'><rect width='10' height='10' fill='red'/></svg>";
    let image = render(
        source,
        Options {
            scale: 2.,
            ..Options::default()
        },
    )
    .unwrap();
    assert_eq!((image.width, image.height), (20, 20));
    assert_eq!(pixel(&image, 19, 19), [255, 0, 0, 255]);
    assert!(
        render(
            source,
            Options {
                max_pixels: 99,
                ..Options::default()
            }
        )
        .is_err()
    );
    assert!(
        render(
            source,
            Options {
                max_operations: 1,
                ..Options::default()
            }
        )
        .is_err()
    );
}

#[test]
fn outlines_and_rules_render_with_default_butt_caps() {
    let image = render("<svg width='20' height='20'><rect x='3' y='3' width='14' height='14' fill='none' stroke='red' stroke-width='2'/><line x1='6' y1='10' x2='14' y2='10' stroke='blue' stroke-width='2'/></svg>", Options::default()).unwrap();
    assert_eq!(pixel(&image, 3, 10), [255, 0, 0, 255]);
    assert_eq!(pixel(&image, 10, 10), [0, 0, 255, 255]);
    assert_eq!(pixel(&image, 5, 10), [0, 0, 0, 0]);
}

#[test]
fn paths_support_relative_lines_curves_and_arcs() {
    for path in [
        "M2 2h6v6h-6z",
        "M2 2L8 2 8 8 2 8Z",
        "M2 2C4 2 6 2 8 2V8H2Z",
        "M2 2Q5 2 8 2V8H2Z",
        "M5 2A3 3 0 1 1 5 8A3 3 0 1 1 5 2Z",
    ] {
        let source = format!("<svg width='10' height='10'><path d='{path}' fill='#ff0000'/></svg>");
        let image = render(&source, Options::default()).unwrap();
        assert_eq!(pixel(&image, 5, 5), [255, 0, 0, 255], "{path}");
    }
}

#[test]
fn clipping_preserves_only_the_declared_area() {
    let source = "<svg width='10' height='10'><defs><clipPath id='c'><rect x='2' y='2' width='6' height='6'/></clipPath></defs><g clip-path='url(#c)'><rect width='10' height='10' fill='red'/></g></svg>";
    let image = render(source, Options::default()).unwrap();
    assert_eq!(pixel(&image, 0, 0), [0, 0, 0, 0]);
    assert_eq!(pixel(&image, 5, 5), [255, 0, 0, 255]);
    assert_eq!(pixel(&image, 8, 8), [0, 0, 0, 0]);
}

#[test]
fn gradients_are_visible_and_interpolate_across_the_shape() {
    let source = "<svg width='10' height='10'><defs><linearGradient id='g'><stop offset='0' stop-color='red'/><stop offset='1' stop-color='blue'/></linearGradient></defs><rect width='10' height='10' fill='url(#g)'/></svg>";
    let image = render(source, Options::default()).unwrap();
    assert_eq!(pixel(&image, 0, 5), [242, 0, 13, 255]);
    assert_eq!(pixel(&image, 9, 5), [13, 0, 242, 255]);
}

#[test]
fn named_css_colors_use_the_shared_palette() {
    let image = render(
        "<svg width='2' height='2'><rect width='2' height='2' fill='steelblue'/></svg>",
        Options::default(),
    )
    .unwrap();
    assert_eq!(pixel(&image, 0, 0), [70, 130, 180, 255]);
}

#[test]
fn text_anchor_and_baseline_position_real_glyphs() {
    use svg_renderer_rust::font::Font;
    let fonts = [Font::new(include_bytes!("fixtures/fonttools/TestTTF-Regular.ttf")).unwrap()];
    let bounds = |anchor, baseline| {
        let svg = format!(
            "<svg width='80' height='60'><text x='40' y='25' font-size='20' text-anchor='{anchor}' dominant-baseline='{baseline}'>AB</text></svg>"
        );
        let image = render(
            &svg,
            Options {
                fonts: &fonts,
                ..Options::default()
            },
        )
        .unwrap();
        let mut bounds = [usize::MAX, usize::MAX, 0, 0];
        for y in 0..60 {
            for x in 0..80 {
                if pixel(&image, x, y)[3] > 0 {
                    bounds[0] = bounds[0].min(x);
                    bounds[1] = bounds[1].min(y);
                    bounds[2] = bounds[2].max(x);
                    bounds[3] = bounds[3].max(y);
                }
            }
        }
        bounds
    };
    let start = bounds("start", "alphabetic");
    let end = bounds("end", "alphabetic");
    let top = bounds("start", "text-before-edge");
    assert!(start[0] >= 40);
    assert!(end[2] < 40);
    assert!(top[1] >= 25);
    assert_eq!(start[2] - start[0], end[2] - end[0]);
}

#[test]
fn nested_text_spans_apply_inherited_baselines_once() {
    use svg_renderer_rust::font::Font;
    let fonts = [Font::new(include_bytes!("fixtures/fonttools/TestTTF-Regular.ttf")).unwrap()];
    for baseline in ["text-before-edge", "middle", "text-after-edge", "hanging"] {
        let render_text = |body| {
            render(
            &format!("<svg width='80' height='100'><g font-size='16' dominant-baseline='{baseline}'>{body}</g></svg>"),
            Options { fonts: &fonts, ..Options::default() },
        ).unwrap()
        };
        let expected = render_text(
            "<text x='10' y='20'>AB</text><text x='10' y='40'>AB</text><text x='10' y='60'>AB</text>",
        );
        let actual = render_text(
            "<text x='10' y='20'><tspan x='10' dy='0'>A<tspan>B</tspan></tspan><tspan x='10' dy='20'>AB</tspan><tspan x='10' y='60'>AB</tspan></text>",
        );
        assert!(actual.rgba == expected.rgba, "{baseline}");
    }
}

#[test]
fn dash_patterns_have_visible_gaps_and_shift_with_offset() {
    let svg = "<svg width='20' height='4'><path d='M0 2H20' stroke='red' stroke-width='2' stroke-dasharray='4,4'/></svg>";
    let image = render(svg, Options::default()).unwrap();
    assert_eq!(pixel(&image, 1, 2), [255, 0, 0, 255]);
    assert_eq!(pixel(&image, 5, 2), [0, 0, 0, 0]);
    assert_eq!(pixel(&image, 9, 2), [255, 0, 0, 255]);
    let shifted = render(
        &svg.replace("stroke-dasharray", "stroke-dashoffset='4' stroke-dasharray"),
        Options::default(),
    )
    .unwrap();
    assert_eq!(pixel(&shifted, 1, 2), [0, 0, 0, 0]);
    assert_eq!(pixel(&shifted, 5, 2), [255, 0, 0, 255]);
}

#[test]
fn transformed_groups_inside_clips_share_the_parent_coordinate_system() {
    let source = "<svg width='20' height='20'><defs><clipPath id='c' transform='translate(1,1)'><g transform='translate(2,2)'><rect width='4' height='4'/></g></clipPath></defs><g transform='translate(3,3)' clip-path='url(#c)'><rect width='15' height='15' fill='red'/></g></svg>";
    let image = render(source, Options::default()).unwrap();
    assert_eq!(pixel(&image, 5, 5), [0, 0, 0, 0]);
    assert_eq!(pixel(&image, 6, 6), [255, 0, 0, 255]);
    assert_eq!(pixel(&image, 10, 10), [0, 0, 0, 0]);
    let pdf = svg_renderer_rust::pdf::render(source, Options::default(), 100_000).unwrap();
    assert!(!String::from_utf8_lossy(&pdf).contains("/Subtype /Image"));
}

#[test]
fn rounded_rectangles_share_elliptical_arc_geometry() {
    let actual = render(
        "<svg width='20' height='10'><rect width='20' height='10' rx='4' ry='2' fill='red'/></svg>",
        Options::default(),
    )
    .unwrap();
    assert!(pixel(&actual, 0, 0)[3] < 100);
    assert_eq!(pixel(&actual, 10, 0), [255, 0, 0, 255]);
    assert_eq!(pixel(&actual, 0, 5), [255, 0, 0, 255]);
    let circular = render(
        "<svg width='10' height='10'><rect width='10' height='10' rx='50'/></svg>",
        Options::default(),
    )
    .unwrap();
    let circle=render("<svg width='10' height='10'><path d='M5 0A5 5 0 0 1 10 5A5 5 0 0 1 5 10A5 5 0 0 1 0 5A5 5 0 0 1 5 0Z'/></svg>", Options::default()).unwrap();
    assert!(circular.rgba == circle.rgba);
}

#[test]
fn transparent_elements_skip_render_work_and_sparse_opacity_avoids_full_layers() {
    let hidden = "<svg width='1000' height='1000'><g opacity='0'><text>invisible without supplied font</text><image href='missing.png'/></g></svg>";
    let image = render(
        hidden,
        Options {
            max_operations: 5000,
            ..Options::default()
        },
    )
    .unwrap();
    assert!(image.rgba.iter().all(|&byte| byte == 0));
    let mut source = String::from("<svg width='100' height='100'>");
    for i in 0..100 {
        source.push_str(&format!(
            "<rect x='{}' y='{}' width='2' height='2' fill='red' opacity='.5'/>",
            i % 10 * 10,
            i / 10 * 10
        ));
    }
    source.push_str("<path d='M0 50h100' fill='none' stroke='blue' opacity='.5'/></svg>");
    let image = render(
        &source,
        Options {
            max_operations: 100000,
            ..Options::default()
        },
    )
    .unwrap();
    assert_eq!(pixel(&image, 0, 0), [255, 0, 0, 128]);
    assert!(pixel(&image, 50, 50)[2] > 0);
}

#[test]
fn rendering_multiple_sprites_debits_one_shared_work_budget() {
    use svg_renderer_rust::raster::render_budgeted;
    let source = "<svg width='8' height='8'><rect width='8' height='8'/></svg>";
    let mut remaining = 10000;
    render_budgeted(source, Options::default(), &mut remaining).unwrap();
    let spent = 10000 - remaining;
    assert!(spent > 0);
    render_budgeted(source, Options::default(), &mut remaining).unwrap();
    assert_eq!(remaining, 10000 - spent * 2);
    remaining = spent - 1;
    assert!(render_budgeted(source, Options::default(), &mut remaining).is_err());
    assert_eq!(remaining, 0);
}

#[test]
fn text_stroke_renders_glyph_outlines_with_group_opacity() {
    use svg_renderer_rust::font::Font;
    let fonts = [Font::new(include_bytes!("fixtures/fonttools/TestTTF-Regular.ttf")).unwrap()];
    let image=render("<svg width='50' height='40'><text x='5' y='30' font-size='26' fill='none' stroke='blue' stroke-width='2' opacity='.5'>A</text></svg>",Options{fonts:&fonts,..Options::default()}).unwrap();
    assert!(
        image
            .rgba
            .as_chunks::<4>()
            .0
            .iter()
            .any(|p| p[2] == 255 && p[3] > 0)
    );
    assert!(image.rgba.as_chunks::<4>().0.iter().all(|p| p[3] <= 128));
    let pdf=svg_renderer_rust::pdf::render("<svg width='50' height='40'><text x='5' y='30' font-size='26' fill='none' stroke='blue' stroke-width='2'>A</text></svg>",Options{fonts:&fonts,..Options::default()},100000).unwrap();
    let streams = pdf
        .windows(8)
        .enumerate()
        .filter(|(_, bytes)| *bytes == b"\nstream\n")
        .filter_map(|(at, _)| {
            image_codecs_rust::inflate::inflate_raw_bounded(&pdf[at + 10..], 100000).ok()
        })
        .map(|(bytes, _)| String::from_utf8_lossy(&bytes).into_owned())
        .collect::<Vec<_>>();
    assert!(streams.iter().any(|stream| stream.contains("0 0 1 rg")));
}

#[test]
fn sparse_contours_charge_active_scanline_edges_instead_of_all_edges() {
    let mut path = String::new();
    for i in 0..200 {
        path.push_str(&format!("M0 {}h2v1h-2z", i * 3));
    }
    let svg = format!("<svg width='4' height='600'><path d='{path}' fill='red'/></svg>");
    let image = render(
        &svg,
        Options {
            max_operations: 100000,
            ..Options::default()
        },
    )
    .unwrap();
    for i in 0..200 {
        assert_eq!(pixel(&image, 0, i * 3), [255, 0, 0, 255]);
        assert_eq!(pixel(&image, 0, i * 3 + 1), [0; 4]);
    }
}

#[test]
fn empty_text_subtrees_do_not_move_following_characters() {
    use svg_renderer_rust::{font::Font, pdf, png};
    let fonts = [Font::new(include_bytes!("fixtures/fonttools/TestTTF-Regular.ttf")).unwrap()];
    // Browser reference: empty spans have no addressable character for x/y/dx/dy.
    // In particular, Vega's empty/null middle line does not add another dy.
    let cases = [
        (
            "middle-line",
            "<tspan x='60'>A</tspan><tspan x='60' dy='25'/><tspan x='60' dy='25'>B</tspan>",
            "<tspan x='60'>A</tspan><tspan x='60' dy='25'>B</tspan>",
        ),
        (
            "two-middle-lines",
            "<tspan x='60'>A</tspan><tspan x='60' dy='25'/><tspan x='60' dy='25'/><tspan x='60' dy='25'>B</tspan>",
            "<tspan x='60'>A</tspan><tspan x='60' dy='25'>B</tspan>",
        ),
        (
            "leading-position",
            "<tspan x='120' y='90' dx='7' dy='11'/><tspan>A</tspan>",
            "<tspan>A</tspan>",
        ),
        (
            "middle-x",
            "<tspan>A</tspan><tspan x='120'/><tspan>B</tspan>",
            "<tspan>A</tspan><tspan>B</tspan>",
        ),
        (
            "middle-y",
            "<tspan>A</tspan><tspan y='90'/><tspan>B</tspan>",
            "<tspan>A</tspan><tspan>B</tspan>",
        ),
        (
            "middle-dx",
            "<tspan>A</tspan><tspan dx='25'/><tspan>B</tspan>",
            "<tspan>A</tspan><tspan>B</tspan>",
        ),
        (
            "middle-dy",
            "<tspan>A</tspan><tspan dy='25'/><tspan>B</tspan>",
            "<tspan>A</tspan><tspan>B</tspan>",
        ),
        (
            "nested-empty",
            "<tspan>A</tspan><tspan x='120' dy='25'><tspan y='90' dx='7'/></tspan><tspan>B</tspan>",
            "<tspan>A</tspan><tspan>B</tspan>",
        ),
        (
            "display-none-descendant",
            "<tspan>A</tspan><tspan x='120' dy='25'><tspan display='none'>X</tspan></tspan><tspan>B</tspan>",
            "<tspan>A</tspan><tspan display='none'>X</tspan><tspan>B</tspan>",
        ),
        (
            "trailing-empty",
            "<tspan>A</tspan><tspan x='120' y='90'/>",
            "<tspan>A</tspan>",
        ),
        (
            "explicit-reset",
            "<tspan>A</tspan><tspan dy='25'/><tspan x='60' y='65'>B</tspan>",
            "<tspan>A</tspan><tspan x='60' y='65'>B</tspan>",
        ),
    ];
    let mut failures = Vec::new();
    for anchor in ["start", "middle", "end"] {
        for (name, actual, expected) in cases {
            let source = |body| {
                format!(
                    "<svg width='180' height='140'><text x='60' y='40' font-size='20' text-anchor='{anchor}'>{body}</text></svg>"
                )
            };
            let options = || Options {
                fonts: &fonts,
                ..Options::default()
            };
            let actual = source(actual);
            let expected = source(expected);
            let a = render(&actual, options()).unwrap();
            let b = render(&expected, options()).unwrap();
            if a.rgba != b.rgba
                || png::encode(&a, 1_000_000, None).unwrap()
                    != png::encode(&b, 1_000_000, None).unwrap()
            {
                failures.push(format!("{name}/{anchor}: PNG"));
            }
            if pdf::render(&actual, options(), 1_000_000).unwrap()
                != pdf::render(&expected, options(), 1_000_000).unwrap()
            {
                failures.push(format!("{name}/{anchor}: PDF"));
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn empty_text_subtrees_preserve_hidden_and_transparent_character_advance() {
    use svg_renderer_rust::{font::Font, pdf};
    let fonts = [Font::new(include_bytes!("fixtures/fonttools/TestTTF-Regular.ttf")).unwrap()];
    for visibility in ["visibility='hidden'", "opacity='0'"] {
        let source = |position| {
            format!(
                "<svg width='140' height='100'><text x='60' y='40' font-size='20'><tspan x='60' {position} {visibility}>A</tspan><tspan x='60'>B</tspan></text></svg>"
            )
        };
        let actual = source("dy='25'");
        let expected = source("y='65'");
        let options = || Options {
            fonts: &fonts,
            ..Options::default()
        };
        assert!(
            render(&actual, options()).unwrap().rgba == render(&expected, options()).unwrap().rgba,
            "{visibility}"
        );
        assert!(
            pdf::render(&actual, options(), 1_000_000).unwrap()
                == pdf::render(&expected, options(), 1_000_000).unwrap(),
            "{visibility} PDF"
        );
        let reset = source("y='40'");
        assert!(
            render(&actual, options()).unwrap().rgba != render(&reset, options()).unwrap().rgba,
            "{visibility} must advance"
        );
    }
    let source = |body| {
        format!(
            "<svg width='140' height='100'><text x='60' y='40' font-size='20'>{body}<tspan x='60'>B</tspan></text></svg>"
        )
    };
    let actual = source("<tspan dy='25' display='none'>A</tspan>");
    let expected = source("");
    let options = || Options {
        fonts: &fonts,
        ..Options::default()
    };
    assert!(render(&actual, options()).unwrap().rgba == render(&expected, options()).unwrap().rgba);
    assert_eq!(
        pdf::render(&actual, options(), 1_000_000).unwrap(),
        pdf::render(&expected, options(), 1_000_000).unwrap()
    );
}

#[test]
fn empty_text_subtrees_preserve_gradient_measurement() {
    use svg_renderer_rust::{font::Font, pdf};
    let fonts = [Font::new(include_bytes!("fixtures/fonttools/TestTTF-Regular.ttf")).unwrap()];
    for paint in [
        "fill='url(#g)'",
        "fill='none' stroke='url(#g)' stroke-width='1'",
    ] {
        let source = |empty| {
            format!(
                "<svg width='140' height='120'><defs><linearGradient id='g' x1='0' y1='0' x2='0' y2='1'><stop offset='0' stop-color='red'/><stop offset='1' stop-color='blue'/></linearGradient></defs><text x='60' y='40' font-size='20' {paint}><tspan x='60'>A</tspan>{empty}<tspan x='60' dy='25'>B</tspan></text></svg>"
            )
        };
        let actual = source("<tspan dy='25'><tspan x='120' y='90'/></tspan>");
        let expected = source("");
        let options = || Options {
            fonts: &fonts,
            ..Options::default()
        };
        assert!(
            render(&actual, options()).unwrap().rgba == render(&expected, options()).unwrap().rgba,
            "{paint}"
        );
        assert!(
            pdf::render(&actual, options(), 1_000_000).unwrap()
                == pdf::render(&expected, options(), 1_000_000).unwrap(),
            "{paint} PDF"
        );
    }
}

#[test]
fn empty_text_subtrees_obey_exact_operation_and_output_limits() {
    use svg_renderer_rust::{font::Font, pdf, raster::render_budgeted};
    let fonts = [Font::new(include_bytes!("fixtures/fonttools/TestTTF-Regular.ttf")).unwrap()];
    let source = format!(
        "<svg width='100' height='100'><text x='30' y='40' font-size='20'>A{}<tspan x='30' dy='25'>B</tspan></text></svg>",
        "<tspan dy='25'><tspan x='80'/></tspan>".repeat(32)
    );
    let options = || Options {
        fonts: &fonts,
        ..Options::default()
    };
    let mut remaining = 1_000_000;
    let expected = render_budgeted(&source, options(), &mut remaining).unwrap();
    let used = 1_000_000 - remaining;
    let mut exact = used;
    assert!(
        render_budgeted(&source, options(), &mut exact)
            .unwrap()
            .rgba
            == expected.rgba
    );
    assert_eq!(exact, 0);
    for limit in [0, used - 1] {
        let mut remaining = limit;
        assert!(render_budgeted(&source, options(), &mut remaining).is_err());
        assert_eq!(remaining, 0);
    }
    assert!(
        pdf::render(
            &source,
            Options {
                max_operations: 0,
                ..options()
            },
            1_000_000
        )
        .is_err()
    );
    let bytes = pdf::render(&source, options(), 1_000_000).unwrap();
    assert_eq!(pdf::render(&source, options(), bytes.len()).unwrap(), bytes);
    assert!(pdf::render(&source, options(), bytes.len() - 1).is_err());
}
