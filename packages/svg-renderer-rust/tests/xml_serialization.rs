use svg_renderer_rust::xml::{parse, parse_with_budget};

#[test]
fn caller_budget_allows_large_svg_and_prepays_parsing() {
    let source = format!(
        "<svg width='1' height='1' aria-label='{}'/>",
        "a".repeat(2 * 1024 * 1024)
    );
    assert_eq!(parse(&source).unwrap_err(), "SVG exceeds input budget");
    let mut remaining = source.len() - 1;
    assert_eq!(
        parse_with_budget(&source, &mut remaining).unwrap_err(),
        "SVG operation limit exceeded"
    );
    assert_eq!(remaining, 0);
    remaining = source.len() + 7;
    assert_eq!(
        parse_with_budget(&source, &mut remaining)
            .unwrap()
            .attribute("width"),
        Some("1")
    );
    assert_eq!(remaining, 7);
    let mut remaining = 1000;
    assert!(parse_with_budget("<svg><path></svg>", &mut remaining).is_err());
    assert_eq!(remaining, 1000 - "<svg><path></svg>".len());
}

#[test]
fn modified_attributes_roundtrip_without_changing_text_or_entities() {
    let mut root = parse("<svg width='10'><text>A &amp; B &lt; C</text></svg>").unwrap();
    root.set_attribute("width", "20");
    root.set_attribute("title", "quote \" & < >\n\r\t");
    let encoded = root.serialize();
    let decoded = parse(&encoded).unwrap();
    assert_eq!(decoded.attribute("width"), Some("20"));
    assert_eq!(decoded.attribute("title"), Some("quote \" & < >\n\r\t"));
    assert_eq!(decoded.text(), "A & B < C");
    assert_eq!(
        decoded
            .attributes
            .iter()
            .filter(|(key, _)| key == "width")
            .count(),
        1
    );
}
