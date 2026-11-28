use super::{
    PandocBlock, PandocInline, render_pandoc_markdown, write_zip_stored, xml_escape_attr_or_text,
};

const NAMESPACES: &str = r#"xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" office:version="1.2""#;

// ODF collapses literal whitespace; encode it explicitly, including in code.
fn text(value: &str) -> String {
    let mut out = String::new();
    for c in value.chars() {
        match c {
            ' ' => out.push_str("<text:s/>"),
            '\t' => out.push_str("<text:tab/>"),
            '\n' => out.push_str("<text:line-break/>"),
            c if c < ' ' && c != '\r' || c == '\u{fffe}' || c == '\u{ffff}' => out.push('\u{fffd}'),
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            c => out.push(c),
        }
    }
    out
}

fn inlines(nodes: &[PandocInline]) -> String {
    let mut out = String::new();
    for node in nodes {
        match node {
            PandocInline::Space | PandocInline::SoftBreak => out.push(' '),
            PandocInline::LineBreak => out.push_str("<text:line-break/>"),
            PandocInline::Text(value)
            | PandocInline::Code(_, value)
            | PandocInline::Math(_, value) => out.push_str(&text(value)),
            PandocInline::Strong(children)
            | PandocInline::Emph(children)
            | PandocInline::Strikeout(children)
            | PandocInline::Subscript(children)
            | PandocInline::Superscript(children)
            | PandocInline::SmallCaps(children) => {
                let style = match node {
                    PandocInline::Strong(_) => "Strong",
                    PandocInline::Emph(_) => "Emph",
                    PandocInline::Strikeout(_) => "Strikeout",
                    PandocInline::Subscript(_) => "Subscript",
                    PandocInline::Superscript(_) => "Superscript",
                    _ => "SmallCaps",
                };
                out.push_str(&format!("<text:span text:style-name=\"{style}\">{}</text:span>", inlines(children)));
            }
            PandocInline::Link(_, children, target, _) => out.push_str(&format!(
                "<text:a xlink:type=\"simple\" xlink:href=\"{}\">{}</text:a>",
                xml_escape_attr_or_text(target), inlines(children)
            )),
            PandocInline::Span(_, children) | PandocInline::Image(_, children, _, _) => out.push_str(&inlines(children)),
            PandocInline::Quoted(kind, children) => {
                let (open, close) = if *kind == "SingleQuote" { ('‘', '’') } else { ('“', '”') };
                out.push(open);
                out.push_str(&inlines(children));
                out.push(close);
            }
            PandocInline::Note(children) => out.push_str(&format!("<text:note text:note-class=\"footnote\"><text:note-citation>*</text:note-citation><text:note-body>{}</text:note-body></text:note>", blocks(children))),
            PandocInline::Raw(..) | PandocInline::NoteReference(_) => {}
        }
    }
    out
}

fn blocks(nodes: &[PandocBlock]) -> String {
    let mut out = String::new();
    for node in nodes {
        match node {
            PandocBlock::Header(level, _, children) => out.push_str(&format!(
                "<text:h text:outline-level=\"{level}\">{}</text:h>",
                inlines(children)
            )),
            PandocBlock::Para(children) | PandocBlock::Plain(children) => {
                out.push_str(&format!("<text:p>{}</text:p>", inlines(children)))
            }
            PandocBlock::CodeBlock(_, value) => {
                out.push_str(&format!("<text:p>{}</text:p>", text(value)))
            }
            PandocBlock::Div(_, children) | PandocBlock::BlockQuote(children) => {
                out.push_str(&blocks(children))
            }
            PandocBlock::Figure(_, _, caption, children) => {
                out.push_str(&blocks(children));
                out.push_str(&blocks(caption));
            }
            PandocBlock::List(numbering, items) => {
                let style = if numbering.is_some() {
                    "Numbered"
                } else {
                    "Bullet"
                };
                out.push_str(&format!("<text:list text:style-name=\"{style}\">"));
                for (index, item) in items.iter().enumerate() {
                    if let Some(numbering) = numbering.as_ref().filter(|_| index == 0) {
                        out.push_str(&format!(
                            "<text:list-item text:start-value=\"{}\">",
                            numbering.start
                        ));
                    } else {
                        out.push_str("<text:list-item>");
                    }
                    out.push_str(&blocks(item));
                    out.push_str("</text:list-item>");
                }
                out.push_str("</text:list>");
            }
            PandocBlock::Table(table) => {
                out.push_str("<table:table>");
                for row in table.head.iter().chain(&table.body) {
                    out.push_str("<table:table-row>");
                    for cell in row {
                        out.push_str("<table:table-cell office:value-type=\"string\">");
                        out.push_str(&blocks(&cell.blocks));
                        out.push_str("</table:table-cell>");
                    }
                    out.push_str("</table:table-row>");
                }
                out.push_str("</table:table>");
            }
            PandocBlock::HorizontalRule => out.push_str("<text:p>────────────────────</text:p>"),
            PandocBlock::Raw(..) => {}
            PandocBlock::Vector(_) => unreachable!("Vector requires JSON, DOCX, or PDF output"),
        }
    }
    out
}

pub(super) fn write(nodes: &[PandocBlock]) -> Vec<u8> {
    let mut styles = String::new();
    for (name, properties) in [
        ("Strong", "fo:font-weight=\"bold\""),
        ("Emph", "fo:font-style=\"italic\""),
        ("Strikeout", "style:text-line-through-style=\"solid\""),
        ("Subscript", "style:text-position=\"sub 58%\""),
        ("Superscript", "style:text-position=\"super 58%\""),
        ("SmallCaps", "fo:font-variant=\"small-caps\""),
    ] {
        styles.push_str(&format!("<style:style style:name=\"{name}\" style:family=\"text\"><style:text-properties {properties}/></style:style>"));
    }
    for (name, tag, attr) in [
        ("Numbered", "number", "style:num-format=\"1\""),
        ("Bullet", "bullet", "text:bullet-char=\"•\""),
    ] {
        styles.push_str(&format!("<text:list-style style:name=\"{name}\">"));
        for level in 1..=10 {
            styles.push_str(&format!(
                "<text:list-level-style-{tag} text:level=\"{level}\" {attr}/>"
            ));
        }
        styles.push_str("</text:list-style>");
    }
    let styles = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><office:document-styles {NAMESPACES}><office:styles>{styles}</office:styles></office:document-styles>"
    );
    let content = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><office:document-content {NAMESPACES}><office:body><office:text>{}</office:text></office:body></office:document-content>",
        blocks(nodes)
    );
    // Keep the existing source part for the native reader's lossless round trip.
    let source = render_pandoc_markdown(nodes, false, true, true, true);
    let manifest = r#"<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text" manifest:version="1.2"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="__pandoc_source.md" manifest:media-type="text/plain"/></manifest:manifest>"#;
    write_zip_stored(&[
        ("mimetype", b"application/vnd.oasis.opendocument.text"),
        ("content.xml", content.as_bytes()),
        ("styles.xml", styles.as_bytes()),
        ("META-INF/manifest.xml", manifest.as_bytes()),
        ("__pandoc_source.md", source.as_bytes()),
    ])
}
