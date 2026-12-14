use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    MemoryVfs,
    commands::archive::try_run_archive_command,
    document::{self, Block, Document, Inline, Paragraph, TextStyle},
};

fn text_pdf(text: &str) -> Vec<u8> {
    document::write_pdf(&Document {
        title: "Portable document".into(),
        blocks: vec![Block::Paragraph(Paragraph {
            inlines: vec![Inline::Text {
                text: text.into(),
                style: TextStyle::default(),
            }],
            ..Default::default()
        })],
    })
    .unwrap()
}

fn info(bytes: &[u8]) -> String {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        bytes,
        &Default::default(),
    ))
    .unwrap();
    let result = try_run_archive_command(
        "pdfinfo",
        &["/input.pdf".into()],
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
    )
    .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    result.stdout
}

#[test]
fn unicode_has_an_embedded_font_and_complete_to_unicode_map() {
    let text = "Zażółć gęślą jaźń. Café, naïve, résumé. “Curly quotes” – —.";
    let bytes = text_pdf(text);
    assert!(bytes.starts_with(b"%PDF-1.7"));
    let raw = String::from_utf8_lossy(&bytes);
    assert!(raw.contains("/FontFile2"));
    assert!(raw.contains("/ToUnicode"));
    for c in text.chars() {
        assert!(
            raw.contains(&format!("<{:04X}>", c as u32)),
            "Missing Unicode mapping for {c}"
        );
    }
    assert!(info(&bytes).contains("Pages:"));
}

#[test]
fn long_documents_have_a_valid_page_tree() {
    let source = (0..180)
        .map(|n| format!("Paragraph {n}: the document continues on the following page."))
        .collect::<Vec<_>>()
        .join("\n");
    let bytes = text_pdf(&source);
    let raw = String::from_utf8_lossy(&bytes);
    let count = raw.matches("/Type /Page ").count();
    assert!((4..=6).contains(&count), "unexpected page count {count}");
    assert!(raw.contains(&format!("/Count {count}")));
    let metadata = info(&bytes);
    assert!(metadata.lines().any(|line| line.starts_with("Pages:") && line.trim_end().ends_with(&count.to_string())), "{metadata}");
}

#[test]
fn rich_document_has_links_and_embedded_image() {
    let html = r##"<h1 id="title">A heading</h1><p><b>Bold</b> <i>Italic</i> <mark>Highlight</mark> <a href="https://example.com">A link</a> <a href="#title">Back</a></p><table><tr><th>Item</th><th>Value</th></tr><tr><td>Alpha</td><td>12.50</td></tr></table><p><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC"/></p>"##;
    let doc = document::from_html(html).unwrap();
    let bytes = document::write_pdf(&doc).unwrap();
    let raw = String::from_utf8_lossy(&bytes);
    assert!(raw.contains("/Subtype /Link"));
    assert!(raw.contains("https://example.com"));
    assert!(raw.contains("/Dest ["));
    assert!(raw.contains("/Subtype /Image"));
    assert!(info(&bytes).contains("Pages:"));
}

#[test]
fn unsupported_glyphs_fail_instead_of_becoming_missing_boxes() {
    let doc = Document {
        title: String::new(),
        blocks: vec![Block::Paragraph(Paragraph {
            inlines: vec![Inline::Text {
                text: "\u{10ffff}".into(),
                style: TextStyle::default(),
            }],
            ..Default::default()
        })],
    };
    assert!(document::write_pdf(&doc).unwrap_err().contains("U+10FFFF"));
}
