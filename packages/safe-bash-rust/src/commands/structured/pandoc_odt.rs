use crate::ExecutionBudget;
use super::{
    PandocBlock, PandocInline, render_pandoc_markdown, write_zip_stored, xml_escape_attr_or_text,
};

use crate::vfs::fuse::FuseFileSystem;
use std::collections::BTreeMap;
use terminal_png_rust::office_image::RasterHeader;

struct Writer<'a> {
    cwd: &'a str,
    fs: &'a dyn FuseFileSystem,
    budget: &'a ExecutionBudget,
    images: BTreeMap<String, (String, Vec<u8>, RasterHeader)>,
    image_bytes: usize,
    list_styles: BTreeMap<(&'static str, &'static str, &'static str), String>,
}

const NAMESPACES: &str = r#"xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" office:version="1.2""#;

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

impl Writer<'_> {
    fn inlines(&mut self, nodes: &[PandocInline]) -> Result<String, String> {
        let mut out = String::new();
        for node in nodes {
            match node {
            PandocInline::Space | PandocInline::SoftBreak => out.push(' '),
            PandocInline::LineBreak => out.push_str("<text:line-break/>"),
            PandocInline::Text(value)
            | PandocInline::Math(_, value) => out.push_str(&text(value)),
            PandocInline::Code(_, value) => out.push_str(&format!(
                "<text:span text:style-name=\"Source_20_Text\">{}</text:span>", text(value)
            )),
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
                out.push_str(&format!("<text:span text:style-name=\"{style}\">{}</text:span>", self.inlines(children)?));
            }
            PandocInline::Link(_, children, target, _) => out.push_str(&format!(
                "<text:a xlink:type=\"simple\" xlink:href=\"{}\">{}</text:a>",
                xml_escape_attr_or_text(target), self.inlines(children)?
            )),
            PandocInline::Span(_, children) => out.push_str(&self.inlines(children)?),
            PandocInline::Image(_, _, source, _) => {
                if !self.images.contains_key(source) {
                    if self.images.len() >= self.budget.limits.max_parse_units {
                        return Err("E_LIMIT: Document resource limit exceeded".into());
                    }
                    let mut resources = super::pandoc_binary_json::read_resources(
                        [source.clone()].into(), self.cwd, self.fs, self.budget,
                    )?;
                    let bytes = resources.remove(source).unwrap();
                    self.image_bytes = self.image_bytes.saturating_add(bytes.len());
                    if self.image_bytes > self.budget.limits.max_memory_bytes {
                        return Err("E_LIMIT: Document resource byte limit exceeded".into());
                    }
                    let header = mcp_protocol_rust::cooperate::block_on(
                        terminal_png_rust::office_image::characterize(&bytes),
                    ).map_err(str::to_string)?;
                    let extension = header.mime.strip_prefix("image/").unwrap();
                    let path = format!("Pictures/image{}.{}", self.images.len() + 1, extension);
                    self.images.insert(source.clone(), (path, bytes, header));
                }
                let (path, _, header) = &self.images[source];
                let width = f64::from(header.width) / header.dpi_x.unwrap_or(96.);
                let height = f64::from(header.height) / header.dpi_y.unwrap_or(96.);
                out.push_str(&format!(
                    "<draw:frame text:anchor-type=\"as-char\" svg:width=\"{width}in\" svg:height=\"{height}in\"><draw:image xlink:href=\"{path}\" xlink:type=\"simple\" xlink:show=\"embed\" xlink:actuate=\"onLoad\"/></draw:frame>"
                ));
            }
            PandocInline::Quoted(kind, children) => {
                let (open, close) = if *kind == "SingleQuote" { ('‘', '’') } else { ('“', '”') };
                out.push(open);
                out.push_str(&self.inlines(children)?);
                out.push(close);
            }
            PandocInline::Note(children) => out.push_str(&format!("<text:note text:note-class=\"footnote\"><text:note-citation>*</text:note-citation><text:note-body>{}</text:note-body></text:note>", self.blocks(children, "")?)),
            PandocInline::Raw(..) | PandocInline::NoteReference(_) => {}
        }
        }
        Ok(out)
    }

    fn blocks(&mut self, nodes: &[PandocBlock], paragraph_style: &str) -> Result<String, String> {
        let mut out = String::new();
        for node in nodes {
            match node {
                PandocBlock::Header(level, _, children) => out.push_str(&format!(
                    "<text:h text:outline-level=\"{level}\">{}</text:h>",
                    self.inlines(children)?
                )),
                PandocBlock::Para(children) | PandocBlock::Plain(children) => {
                    out.push_str("<text:p");
                    if !paragraph_style.is_empty() {
                        out.push_str(&format!(" text:style-name=\"{paragraph_style}\""));
                    }
                    out.push_str(&format!(">{}</text:p>", self.inlines(children)?));
                }
                PandocBlock::CodeBlock(_, value) => {
                    // ODT readers join preformatted paragraphs with newlines.
                    for line in value.split('\n') {
                        out.push_str("<text:p text:style-name=\"Preformatted_20_Text\">");
                        let mut remaining = line;
                        while !remaining.is_empty() {
                            let content = remaining.trim_start_matches(' ');
                            let spaces = remaining.len() - content.len();
                            if spaces > 0 {
                                out.push_str(&format!("<text:s text:c=\"{spaces}\"/>"));
                            }
                            let end = content.find(' ').unwrap_or(content.len());
                            out.push_str(&text(&content[..end]));
                            remaining = &content[end..];
                        }
                        out.push_str("</text:p>");
                    }
                }
                PandocBlock::Div(_, children) => {
                    out.push_str(&self.blocks(children, paragraph_style)?)
                }
                PandocBlock::BlockQuote(children) => {
                    out.push_str(&self.blocks(children, "Quotations")?)
                }
                PandocBlock::Figure(_, _, caption, children) => {
                    out.push_str(&self.blocks(children, paragraph_style)?);
                    out.push_str(&self.blocks(caption, paragraph_style)?);
                }
                PandocBlock::List(numbering, items) => {
                    let style = if let Some(numbering) = numbering {
                        let format = match numbering.style.as_str() {
                            "LowerAlpha" => "a",
                            "UpperAlpha" => "A",
                            "LowerRoman" => "i",
                            "UpperRoman" => "I",
                            _ => "1",
                        };
                        let (prefix, suffix) = match numbering.delimiter.as_str() {
                            "OneParen" => ("", ")"),
                            "TwoParens" => ("(", ")"),
                            _ => ("", "."),
                        };
                        let next = self.list_styles.len() + 1;
                        self.list_styles.entry((format, prefix, suffix))
                            .or_insert_with(|| format!("Numbered{next}"))
                            .as_str()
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
                        out.push_str(&self.blocks(item, paragraph_style)?);
                        out.push_str("</text:list-item>");
                    }
                    out.push_str("</text:list>");
                }
                PandocBlock::Table(table) => {
                    out.push_str("<table:table>");
                    for (rows, header) in [(&table.head, true), (&table.body, false)] {
                        if header && !rows.is_empty() {
                            out.push_str("<table:table-header-rows>");
                        }
                        for row in rows {
                            out.push_str("<table:table-row>");
                            for cell in row {
                                out.push_str("<table:table-cell office:value-type=\"string\">");
                                out.push_str(&self.blocks(&cell.blocks, "")?);
                                out.push_str("</table:table-cell>");
                            }
                            out.push_str("</table:table-row>");
                        }
                        if header && !rows.is_empty() {
                            out.push_str("</table:table-header-rows>");
                        }
                    }
                    out.push_str("</table:table>");
                }
                PandocBlock::HorizontalRule => {
                    out.push_str("<text:p>────────────────────</text:p>")
                }
                PandocBlock::Raw(..) => {}
                PandocBlock::Vector(_) => unreachable!("Vector requires JSON, DOCX, or PDF output"),
            }
        }
        Ok(out)
    }
}

pub(super) fn write(
    nodes: &[PandocBlock],
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Result<Vec<u8>, String> {
    let mut writer = Writer {
        cwd,
        fs,
        budget,
        images: BTreeMap::new(),
        image_bytes: 0,
        list_styles: BTreeMap::new(),
    };
    let body = writer.blocks(nodes, "")?;
    let mut styles = String::new();
    styles.push_str("<style:style style:name=\"Preformatted_20_Text\" style:display-name=\"Preformatted Text\" style:family=\"paragraph\"><style:text-properties fo:font-family=\"monospace\"/></style:style>");
    styles.push_str("<style:style style:name=\"Source_20_Text\" style:display-name=\"Source Text\" style:family=\"text\"><style:text-properties fo:font-family=\"monospace\"/></style:style>");
    styles.push_str("<style:style style:name=\"Quotations\" style:family=\"paragraph\"><style:paragraph-properties fo:margin-left=\"0.5in\" fo:margin-right=\"0.5in\"/></style:style>");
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
    styles.push_str("<text:list-style style:name=\"Bullet\">");
    for level in 1..=10 {
        styles.push_str(&format!(
            "<text:list-level-style-bullet text:level=\"{level}\" text:bullet-char=\"•\"/>"
        ));
    }
    styles.push_str("</text:list-style>");
    for ((format, prefix, suffix), name) in &writer.list_styles {
        styles.push_str(&format!("<text:list-style style:name=\"{name}\">"));
        for level in 1..=10 {
            styles.push_str(&format!(
                "<text:list-level-style-number text:level=\"{level}\" style:num-format=\"{format}\" style:num-prefix=\"{prefix}\" style:num-suffix=\"{suffix}\"/>"
            ));
        }
        styles.push_str("</text:list-style>");
    }
    let styles = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><office:document-styles {NAMESPACES}><office:styles>{styles}</office:styles></office:document-styles>"
    );
    let content = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><office:document-content {NAMESPACES}><office:body><office:text>{}</office:text></office:body></office:document-content>",
        body
    );
    // Keep the existing source part for the native reader's lossless round trip.
    let source = render_pandoc_markdown(nodes, false, true, true, true);
    let mut manifest = String::from(
        r#"<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text" manifest:version="1.2"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="__pandoc_source.md" manifest:media-type="text/plain"/>"#,
    );
    for (path, _, header) in writer.images.values() {
        manifest.push_str(&format!(
            "<manifest:file-entry manifest:full-path=\"{path}\" manifest:media-type=\"{}\"/>",
            header.mime
        ));
    }
    manifest.push_str("</manifest:manifest>");
    let mut entries: Vec<(&str, &[u8])> = vec![
        ("mimetype", b"application/vnd.oasis.opendocument.text"),
        ("content.xml", content.as_bytes()),
        ("styles.xml", styles.as_bytes()),
        ("META-INF/manifest.xml", manifest.as_bytes()),
        ("__pandoc_source.md", source.as_bytes()),
    ];
    for (path, bytes, _) in writer.images.values() {
        entries.push((path.as_str(), bytes));
    }
    let bytes = write_zip_stored(&entries);
    if bytes.len() > budget.limits.max_memory_bytes {
        return Err("E_LIMIT: Document output byte limit exceeded".into());
    }
    Ok(bytes)
}
