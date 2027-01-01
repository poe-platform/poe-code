use svg_renderer_rust::xml::parse;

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
