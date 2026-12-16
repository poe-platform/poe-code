use document_converter_rust::{Format, convert};

fn request(json: &str) -> Vec<u8> {
    let mut bytes = (json.len() as u32).to_le_bytes().to_vec();
    bytes.extend_from_slice(json.as_bytes());
    bytes
}

#[test]
fn html_and_pandoc_pdf_exports_shape_arabic_hebrew_and_combining_text() {
    for json in [
        r#"{"mode":"html","html":"<p>Arabic: مرحبا بالعالم</p>"}"#,
        r#"{"mode":"html","html":"<p dir='rtl'>שלום עולם</p>"}"#,
        r#"{"mode":"html","html":"<p>á</p>"}"#,
        r#"{"mode":"pandoc","document":{"metadata":{},"blocks":[{"t":"Para","c":[{"t":"Str","c":"مرحبا بالعالم"}]}]}}"#,
        r#"{"mode":"pandoc","document":{"metadata":{},"blocks":[{"t":"Para","c":[{"t":"Span","c":[["",[],[["dir","rtl"]]],[{"t":"Str","c":"שלום עולם"}]]}]}]}}"#,
    ] {
        let output = convert(&request(json), Format::Pdf).unwrap();
        assert!(output.bytes.starts_with(b"%PDF-1.7"));
        let pdf = String::from_utf8_lossy(&output.bytes);
        assert!(pdf.contains("/ToUnicode"));
        assert!(pdf.contains("/FontFile2"));
    }
}

#[test]
fn pdf_scalar_profile_does_not_restrict_word_text_or_supported_pdf_text() {
    let rtl = request(r#"{"mode":"html","html":"<p>مرحبا بالعالم</p><p>שלום עולם</p>"}"#);
    let word = convert(&rtl, Format::Docx).unwrap();
    let xml = String::from_utf8_lossy(&word.bytes);
    assert!(xml.contains("مرحبا بالعالم"));
    assert!(xml.contains("שלום עולם"));

    let supported =
        request(r#"{"mode":"html","html":"<p>Zażółć gęślą jaźń. déjà vu. Ελληνικά. Привет.</p>"}"#);
    let pdf = convert(&supported, Format::Pdf).unwrap();
    assert!(pdf.bytes.starts_with(b"%PDF-1.7"));
}

#[test]
fn cjk_paragraphs_and_table_cells_export_in_html_and_pandoc() {
    for json in [
        r#"{"mode":"html","html":"<h1>東京</h1><p>Ω 東京 李 Zoë</p><table><tr><th>担当者</th></tr><tr><td>李</td></tr></table>"}"#,
        r#"{"mode":"pandoc","document":{"metadata":{},"blocks":[{"t":"Para","c":[{"t":"Str","c":"Ω 東京 李 Zoë"}]}]}}"#,
    ] {
        let result = convert(&request(json), Format::Pdf).unwrap();
        let pdf = String::from_utf8_lossy(&result.bytes);
        assert!(pdf.starts_with("%PDF-1.7"));
        for c in "Ω東京李Zoë".chars() {
            assert!(pdf.contains(&format!("<{:04X}>", c as u32)), "missing {c}");
        }
        assert!(pdf.split("/BaseFont /").skip(1).any(|part| {
            part.split_ascii_whitespace().next().is_some_and(|name| {
                name.strip_suffix("+DocumentCjkFallback")
                    .is_some_and(|prefix| {
                        prefix.len() == 6 && prefix.bytes().all(|byte| byte.is_ascii_uppercase())
                    })
            })
        }));
    }
}

#[test]
fn explicit_ltr_pdf_blocks_keep_the_default_paragraph_direction() {
    let plain = convert(
        &request(r#"{"mode":"html","html":"<p>שלום 123</p>"}"#),
        Format::Pdf,
    )
    .unwrap();
    let ltr = convert(
        &request(r#"{"mode":"html","html":"<p dir='ltr'>שלום 123</p>"}"#),
        Format::Pdf,
    )
    .unwrap();
    let rtl = convert(
        &request(r#"{"mode":"html","html":"<p dir='rtl'>שלום 123</p>"}"#),
        Format::Pdf,
    )
    .unwrap();
    assert_eq!(plain.bytes, ltr.bytes);
    assert_ne!(ltr.bytes, rtl.bytes);
}
