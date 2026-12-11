use document_converter_rust::{Format, convert};

fn request(blocks: &str, limits: &str) -> Vec<u8> {
    let json = format!(
        r#"{{"mode":"pandoc","document":{{"blocks":{blocks},"metadata":{{}}}},"limits":{limits}}}"#
    );
    let mut bytes = (json.len() as u32).to_le_bytes().to_vec();
    bytes.extend_from_slice(json.as_bytes());
    bytes
}

const DEFINITIONS: &str = r#"[{"t":"DefinitionList","c":[[[{"t":"Emph","c":[{"t":"Str","c":"Term"}]}],[[{"t":"Plain","c":[{"t":"Str","c":"First meaning."}]}],[{"t":"Para","c":[{"t":"Str","c":"Second meaning."}]}]]],[[{"t":"Str","c":"Other"}],[[{"t":"Para","c":[{"t":"Str","c":"Third meaning."}]}]]]]}]"#;

#[test]
fn docx_definition_terms_and_separate_definitions_are_editable_paragraphs() {
    let output = convert(&request(DEFINITIONS, "{}"), Format::Docx).unwrap();
    let xml = String::from_utf8_lossy(&output.bytes);
    let mut end = 0;
    for text in [
        "Term",
        "First meaning.",
        "Second meaning.",
        "Other",
        "Third meaning.",
    ] {
        let start = xml[end..].find("<w:p>").unwrap() + end;
        end = start + xml[start..].find("</w:p>").unwrap() + "</w:p>".len();
        let paragraph = &xml[start..end];
        assert!(paragraph.contains(text), "{paragraph}");
        assert_eq!(
            paragraph.contains("<w:b/>"),
            matches!(text, "Term" | "Other")
        );
        assert_eq!(
            paragraph.contains("<w:keepNext/>"),
            matches!(text, "Term" | "Other")
        );
        assert_eq!(paragraph.contains("<w:i/>"), text == "Term");
    }
}

#[test]
fn definition_mapping_honors_node_and_depth_budgets() {
    for limits in [r#"{"nodes":3}"#, r#"{"depth":1}"#] {
        let error = convert(&request(DEFINITIONS, limits), Format::Docx)
            .err()
            .unwrap();
        assert_eq!(error.code, "E_LIMIT");
    }
    // Empty terms and definitions still allocate structure and must be bounded.
    let empty = r#"[{"t":"DefinitionList","c":[[[],[[],[],[],[]]]]}]"#;
    let error = convert(&request(empty, r#"{"nodes":3}"#), Format::Docx)
        .err()
        .unwrap();
    assert_eq!(error.code, "E_LIMIT");
}

#[test]
fn definitions_do_not_enable_other_formats_or_hide_unsupported_children() {
    let error = convert(&request(DEFINITIONS, "{}"), Format::Pdf)
        .err()
        .unwrap();
    assert_eq!(error.code, "E_CAPABILITY");
    let unsupported = r#"[{"t":"DefinitionList","c":[[[{"t":"Str","c":"Term"}],[[{"t":"RawBlock","c":["latex","unsupported"]}]]]]}]"#;
    let error = convert(&request(unsupported, "{}"), Format::Docx)
        .err()
        .unwrap();
    assert_eq!(error.code, "E_UNSUPPORTED_FEATURE");
    assert!(error.message.contains("RawBlock"));
}
