use svg_renderer_rust::{
    font::Font,
    pdf, png,
    raster::{Options, render, render_budgeted},
};

#[test]
fn svg_whitespace_matches_recorded_browser_relations() {
    let fonts = [Font::new(include_bytes!("fixtures/fonttools/TestTTF-Regular.ttf")).unwrap()];
    let mut failures = Vec::new();
    for (name, source, control, equal) in include!("fixtures/whitespace.rs")
        .into_iter()
        .chain(include!("fixtures/whitespace_display.rs"))
    {
        let options = || Options {
            fonts: &fonts,
            ..Options::default()
        };
        let actual = render(source, options()).unwrap();
        let expected = render(control, options()).unwrap();
        if (actual.rgba == expected.rgba) != equal {
            failures.push(format!("{name}: raster"));
        }
        if (png::encode(&actual, 1_000_000, None).unwrap()
            == png::encode(&expected, 1_000_000, None).unwrap())
            != equal
        {
            failures.push(format!("{name}: PNG"));
        }
        if (pdf::render(source, options(), 1_000_000).unwrap()
            == pdf::render(control, options(), 1_000_000).unwrap())
            != equal
        {
            failures.push(format!("{name}: PDF"));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn suppressed_whitespace_still_consumes_work() {
    let svg = format!(
        "<svg width=\"1\" height=\"1\"><text>{}</text></svg>",
        " ".repeat(4096)
    );
    assert_eq!(
        render(
            &svg,
            Options {
                max_operations: svg.len() * 2,
                ..Options::default()
            }
        )
        .err()
        .unwrap(),
        "SVG operation limit exceeded"
    );
    assert!(render(&svg, Options::default()).is_ok());
}

#[test]
fn whitespace_and_attributes_obey_exact_and_one_short_budgets() {
    let fonts = [Font::new(include_bytes!("fixtures/fonttools/TestTTF-Regular.ttf")).unwrap()];
    let spaces = " ".repeat(4096);
    let inputs = [
        "<svg width=\"1\" height=\"1\"><text></text></svg>".to_owned(),
        format!("<svg width=\"1\" height=\"1\"><text>{spaces}</text></svg>"),
        format!(
            "<svg width=\"1\" height=\"1\"><text style=\"{spaces}white-space:normal\">  AB  </text></svg>"
        ),
        "<svg width=\"1\" height=\"1\"><text style=\"white-space:normal\">  AB  </text></svg>"
            .to_owned(),
        "<svg width=\"1\" height=\"1\"><text xml:space=\"preserve\">  AB  </text></svg>".to_owned(),
    ];
    let mut spent = Vec::new();
    for svg in &inputs {
        let options = || Options {
            fonts: &fonts,
            ..Options::default()
        };
        let mut remaining = 1_000_000;
        let expected = render_budgeted(svg, options(), &mut remaining).unwrap();
        let used = 1_000_000 - remaining;
        let mut exact = used;
        assert_eq!(
            render_budgeted(svg, options(), &mut exact).unwrap().rgba,
            expected.rgba
        );
        assert_eq!(exact, 0);
        let mut short = used - 1;
        assert_eq!(
            render_budgeted(svg, options(), &mut short).err().unwrap(),
            "SVG operation limit exceeded"
        );
        assert_eq!(short, 0);
        spent.push(used);
    }
    // Source parsing, normalization scanning and replacement capacity all debit work.
    assert!(spent[1] - spent[0] >= spaces.len() * 3);
    // Inline declarations are charged before both attribute and declaration scans.
    assert!(spent[2] - spent[3] >= spaces.len() * 3);
}
