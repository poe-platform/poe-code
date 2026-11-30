use config_mutations_rust::yaml::document;

#[test]
fn yq_accepts_unindented_quoted_continuations() {
    for line_break in ["\n", "\u{85}", "\u{2028}", "\u{2029}"] {
        for quote in ['\'', '"'] {
            let source: Vec<u16> = format!("a: !custom {quote}{line_break}{quote}\n")
                .encode_utf16()
                .collect();
            let doc = document::scan_yq(&source).unwrap();
            let scalar = &doc.nodes[doc.nodes[doc.root].children[1]];
            assert!(scalar.quoted);
            assert!(
                scalar
                    .text
                    .iter()
                    .all(|unit| char::from_u32(*unit as u32).unwrap().is_whitespace())
            );
        }
    }
    // Configuration YAML keeps its existing indentation rules.
    assert!(document::scan(&"a: \"\n\"\n".encode_utf16().collect::<Vec<_>>()).is_err());
}
