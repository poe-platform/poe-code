use super::super::png_pixels::Raster;
use super::{
    pdf_office::{LayoutBlock, TextStyle},
    pdf_document::render_layout as render_blocks,
    pdf_pptx::{archive, document, elements, relationships},
};
use crate::commands::structured::xml;

fn attr<'a>(element: &'a xml::Element, name: &str) -> Option<&'a str> {
    element
        .attrs
        .iter()
        .find(|(key, _)| key != "xmlns" && !key.starts_with("xmlns:") && key.rsplit(':').next() == Some(name))
        .map(|(_, value)| value.as_str())
}
fn flush(text: &mut String, styles: &mut Vec<TextStyle>, blocks: &mut Vec<LayoutBlock>, heading: bool) {
    if !text.trim_matches(|c: char| c != '\n' && c.is_whitespace()).is_empty() {
        blocks.push(LayoutBlock::Text(std::mem::take(text), heading, std::mem::take(styles)));
    }
    text.clear();
    styles.clear();
}
pub(in super::super) fn render_docx(
    bytes: &[u8],
    title: &str,
    filter: Option<&str>,
    limit: usize,
) -> Option<Vec<u8>> {
    let entries = archive(bytes, limit)?;
    if !entries.contains_key("word/document.xml") {
        return render_blocks(Vec::new(), title, filter, limit, (612., 792.));
    }
    let doc = document(&entries, "word/document.xml")?;
    let source = super::super::office_xml::decode(entries.get("word/document.xml")?).ok()?;
    let numbering = entries.get("word/numbering.xml")
        .map(|bytes| super::super::office_xml::decode(bytes)).transpose().ok()?.unwrap_or_default();
    let mut markers = super::super::office_docx::paragraph_markers(&source, &numbering).ok()?.into_iter();
    let mut heading_styles = std::collections::BTreeSet::from(["title".to_owned(), "subtitle".to_owned()]);
    if let Some(styles) = document(&entries, "word/styles.xml") {
        for style in elements(&styles.nodes, "style") {
            let id = attr(style, "styleId").unwrap_or("").to_lowercase();
            let name = elements(&style.children, "name").first()
                .and_then(|name| attr(name, "val")).unwrap_or("").to_lowercase();
            let size = elements(&style.children, "sz").first()
                .and_then(|size| attr(size, "val")).and_then(|size| size.parse::<f64>().ok()).unwrap_or(0.);
            if !id.is_empty() && id != "normal"
                && (id.starts_with("heading") || id == "title" || name.starts_with("heading")
                    || name.contains("section") || matches!(name.as_str(), "title" | "subtitle")
                    || size >= 26. || size >= 24. && !elements(&style.children, "b").is_empty()) {
                heading_styles.insert(id);
            }
        }
    }
    let mut page_size = (612., 792.);
    if let Some(section) = elements(&doc.nodes, "sectPr").last()
        && let Some(xml::Node::Element(size)) = section.children.iter().find(|node| {
            matches!(node, xml::Node::Element(e) if e.tag.rsplit(':').next() == Some("pgSz"))
        })
    {
        let dimension = |name, fallback| {
            let points = match attr(size, name) {
                Some(value) => {
                    let value = value.trim();
                    if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) { return None; }
                    value.parse::<f64>().ok()? / 20.
                },
                None => fallback,
            };
            (points.is_finite() && points > 0. && points <= 14400.).then_some(points)
        };
        page_size = (dimension("w", 612.)?, dimension("h", 792.)?);
    }
    let content_width = (page_size.0 - 108.).max(1.);
    let targets = relationships(&entries, "word/document.xml")?;
    let mut blocks = Vec::new();
    let mut retained = 0usize;
    let mut pending: Vec<_> = doc.nodes.iter().rev().collect();
    while let Some(node) = pending.pop() {
        let xml::Node::Element(paragraph) = node else { continue };
        match paragraph.tag.rsplit(':').next() {
            Some("tbl") if elements(&paragraph.children, "drawing").is_empty()
                && elements(&paragraph.children, "pict").is_empty() => {
                let rows: Vec<_> = elements(&paragraph.children, "tr").into_iter().map(|row| {
                    elements(&row.children, "tc").into_iter().map(|cell| {
                        let mut text = String::new();
                        for element in elements(&cell.children, "t") {
                            for node in &element.children {
                                if let xml::Node::Text(value, _) | xml::Node::Cdata(value) = node {
                                    text.push_str(value);
                                }
                            }
                        }
                        text.trim().to_owned()
                    }).collect::<Vec<_>>()
                }).filter(|row| !row.is_empty()).collect();
                if !rows.is_empty() {
                    blocks.push(LayoutBlock::Table(rows));
                }
                for _ in elements(&paragraph.children, "p") { markers.next(); }
                continue;
            }
            Some("p") => {},
            _ => {
                pending.extend(paragraph.children.iter().rev());
                continue;
            }
        }
        let style = elements(&paragraph.children, "pStyle").first()
            .and_then(|style| attr(style, "val")).unwrap_or("").to_lowercase();
        let size = elements(&paragraph.children, "sz").first()
            .and_then(|size| attr(size, "val")).and_then(|size| size.parse::<f64>().ok()).unwrap_or(0.);
        let heading = style.starts_with("heading") || heading_styles.contains(&style) || size >= 28.;
        for properties in elements(&paragraph.children, "pPr") {
            for before in elements(&properties.children, "pageBreakBefore") {
                if matches!(attr(before, "val"), None | Some("1" | "true" | "on")) {
                    blocks.push(LayoutBlock::PageBreak(true));
                }
            }
        }
        let first_block = blocks.len();
        let marker = markers.next().unwrap_or_default();
        let mut text = if marker.is_empty() { String::new() } else { marker + " " };
        let mut styles = Vec::new();
        let mut pending: Vec<_> = paragraph.children.iter().rev().map(|node| (node, false, false)).collect();
        while let Some((node, mut bold, mut italic)) = pending.pop() {
            let xml::Node::Element(element) = node else {
                continue;
            };
            if element.tag.rsplit(':').next() == Some("r") {
                bold = false;
                italic = false;
                for properties in &element.children {
                    if let xml::Node::Element(properties) = properties
                        && properties.tag.rsplit(':').next() == Some("rPr") {
                        for property in &properties.children {
                            if let xml::Node::Element(property) = property {
                                let enabled = matches!(attr(property, "val"), None | Some("1" | "true" | "on"));
                                match property.tag.rsplit(':').next() {
                                    Some("b") => bold = enabled,
                                    Some("i") => italic = enabled,
                                    _ => {},
                                }
                            }
                        }
                    }
                }
            }
            match element.tag.rsplit(':').next()? {
                "pPr" | "rPr" => {}
                "t" => {
                    for node in &element.children {
                        if let xml::Node::Text(value, _) | xml::Node::Cdata(value) = node {
                            if bold || italic {
                                styles.push(TextStyle { start: text.len(), end: text.len() + value.len(), bold, italic });
                            }
                            text.push_str(value);
                        }
                    }
                }
                "tab" => text.push('\t'),
                "br" if attr(element, "type") == Some("page") => {
                    flush(&mut text, &mut styles, &mut blocks, heading);
                    blocks.push(LayoutBlock::PageBreak(false));
                }
                "br" | "cr" => text.push('\n'),
                "drawing" | "pict" => {
                    flush(&mut text, &mut styles, &mut blocks, heading);
                    let blips = elements(&element.children, "blip");
                    let Some(blip) = blips.first() else {
                        continue;
                    };
                    let image = entries.get(targets.get(attr(blip, "embed")?)?)?;
                    if !image.starts_with(b"\x89PNG\r\n\x1a\n") && !image.starts_with(b"\xff\xd8") {
                        return None;
                    }
                    let raster = Raster::decode(image, limit).ok()?;
                    retained = retained.checked_add(raster.pixels.len().checked_mul(4)?)?;
                    if retained > limit {
                        return None;
                    }
                    let extent = elements(&element.children, "extent")
                        .into_iter()
                        .chain(elements(&element.children, "ext"))
                        .next();
                    let dimension = |name, default| -> Option<f64> {
                        let value = match extent.and_then(|e| attr(e, name)) {
                            Some(v) => {
                                if v.len() > 64 {
                                    return None;
                                }
                                let v = v.trim();
                                if v.is_empty() || !v.bytes().all(|byte| byte.is_ascii_digit()) {
                                    return None;
                                }
                                v.parse::<f64>().ok()? / 12700.
                            }
                            None => default,
                        };
                        (value.is_finite() && value > 0.).then_some(value)
                    };
                    let mut width = dimension("cx", 432.)?;
                    let mut height = dimension("cy", 226.8)?;
                    if width > content_width {
                        height *= content_width / width;
                        width = content_width;
                    }
                    blocks.push(LayoutBlock::Image(raster, width, height));
                }
                _ => pending.extend(element.children.iter().rev().map(|node| (node, bold, italic))),
            }
        }
        flush(&mut text, &mut styles, &mut blocks, heading);
        if blocks.len() == first_block {
            blocks.push(LayoutBlock::Text(String::new(), heading, Vec::new()));
        }
    }
    render_blocks(blocks, title, filter, limit, page_size)
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::PageSource;

    #[test]
    fn docx_namespace_declarations_do_not_shadow_dimensions() {
        let namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
        let dimensions = r#"w:w="15840" w:h="12240" w:orient="landscape""#;
        let convert = |attributes: &str| {
            let xml = format!(r#"<w:document xmlns:w="{namespace}"><w:body><w:p><w:r><w:t>First page</w:t></w:r></w:p><w:p><w:r><w:t>Second page</w:t></w:r></w:p><w:sectPr><w:pgSz {attributes}/></w:sectPr></w:body></w:document>"#);
            let input = crate::commands::structured::write_zip_stored(&[("word/document.xml", xml.as_bytes())]);
            render_docx(&input, "doc", None, 1 << 20)
        };
        let expected = convert(dimensions).unwrap();
        assert!(String::from_utf8_lossy(&expected).contains("/MediaBox [0 0 792 612]"));
        for attributes in [
            format!(r#"xmlns:w="{namespace}" {dimensions}"#),
            format!(r#"{dimensions} xmlns:w="{namespace}""#),
            format!(r#"xmlns:localw="{namespace}" {dimensions}"#),
            format!(r#"xmlns:w="{namespace}" xmlns:h="urn:unused" {dimensions}"#),
            format!(r#"xmlns="urn:unused" xmlns:word="{namespace}" word:w="15840" word:h="12240""#),
        ] {
            assert!(convert(&attributes).as_ref() == Some(&expected), "{attributes}");
        }
        let fixture = include_bytes!("../../../safe-bash-command-soffice/src/fixtures/docx-namespaces/landscape.docx");
        assert!(render_docx(fixture, "doc", None, 1 << 20).as_ref() == Some(&expected));
        let mut pdf = PageSource::open(&expected, "", false, None, &Default::default(), None).unwrap();
        assert_eq!(pdf.len(), 1);
        let lines = pdf.text_lines(1, None, false, true).unwrap();
        assert_eq!(lines.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(), ["First page", "Second page"]);
        for value in ["", "bad", "0", "-1", "NaN", "Infinity", "288001", "1.5"] {
            assert!(convert(&format!(r#"xmlns:w="{namespace}" w:w="{value}" w:h="12240""#)).is_none());
        }
    }

    #[test]
    fn preserves_basic_table_grids() {
        let paragraph = |text: &str| LayoutBlock::Text(text.into(), false, Vec::new());
        let grid = vec![vec!["Name".into(), "Count".into()], vec!["Alpha".into(), "Seven".into()]];
        let mut overflow = vec![vec!["Name".into(), "Count".into()]];
        overflow.extend((1..=40).map(|i| vec![format!("Row {i}"), format!("Value {i}")]));
        for (input, expected, pages) in [
            (include_bytes!("../../../safe-bash-command-soffice/src/fixtures/tables/grid.docx").as_slice(),
                vec![paragraph("Before table"), LayoutBlock::Table(grid), paragraph("After table")], 1),
            (include_bytes!("../../../safe-bash-command-soffice/src/fixtures/tables/empty-cell.docx").as_slice(),
                vec![LayoutBlock::Table(vec![vec!["Left".into(), "Middle".into(), "Right".into()], vec!["A".into(), "".into(), "C".into()]])], 1),
            (include_bytes!("../../../safe-bash-command-soffice/src/fixtures/tables/overflow.docx").as_slice(),
                vec![LayoutBlock::Table(overflow)], 2),
            (include_bytes!("../../../safe-bash-command-soffice/src/fixtures/tables/plain.docx").as_slice(),
                ["Before table", "Name", "Count", "Alpha", "Seven", "After table"].map(paragraph).into(), 1),
        ] {
            let bytes = render_docx(input, "doc", None, 1 << 20).unwrap();
            assert_eq!(PageSource::open(&bytes, "", false, None, &Default::default(), None).unwrap().len(), pages);
            // Compare the entire PDF, including borders, font selection and pagination.
            assert!(bytes == render_blocks(expected, "doc", None, 1 << 20, (612., 792.)).unwrap());
        }
    }

    #[test]
    fn preserves_empty_paragraphs() {
        let paragraph = |text| format!("<w:p><w:r><w:t>{text}</w:t></w:r></w:p>");
        for (blank, count) in [
            ("<w:p/>", 1), ("<w:p></w:p>", 1), ("<w:p><w:r/></w:p>", 1),
            ("<w:p><w:r><w:t></w:t></w:r></w:p>", 1),
            (r#"<w:p><w:r><w:t xml:space="preserve"> </w:t></w:r></w:p>"#, 1),
            ("<w:p/><w:p/>", 2),
        ] {
            for placement in ["middle", "leading", "overflow", "trailing"] {
                let body = match placement {
                    "middle" => paragraph("FIRST") + blank + &paragraph("SECOND"),
                    "leading" => blank.to_owned() + &paragraph("SECOND"),
                    "overflow" => paragraph("Filler").repeat(31) + &paragraph("FIRST") + blank + &paragraph("SECOND"),
                    _ => paragraph("Filler").repeat(32) + &paragraph("FIRST") + blank,
                };
                let convert = |body| {
                    let xml = format!(r#"<w:document xmlns:w="w"><w:body>{body}</w:body></w:document>"#);
                    let input = crate::commands::structured::write_zip_stored(&[("word/document.xml", xml.as_bytes())]);
                    render_docx(&input, "doc", None, 1 << 20).unwrap()
                };
                let bytes = convert(body);
                let mut pdf = PageSource::open(&bytes, "", false, None, &Default::default(), None).unwrap();
                let pages = if placement == "overflow" || placement == "trailing" { 2 } else { 1 };
                assert_eq!(pdf.len(), pages, "{blank}, {placement}");
                let lines = pdf.text_lines(pages, None, false, true).unwrap();
                if placement == "trailing" {
                    assert!(lines.iter().all(|line| line.text.is_empty()));
                } else {
                    let second = lines.iter().find(|line| line.text.contains("SECOND")).unwrap();
                    let control = convert(paragraph("SECOND"));
                    let mut control = PageSource::open(&control, "", false, None, &Default::default(), None).unwrap();
                    let control = control.text_lines(1, None, false, true).unwrap();
                    let offset = match placement { "middle" => -20 * (count + 1), "leading" => -20 * count, _ => -20 * (count - 1) };
                    assert!((second.bounds[1] - control[0].bounds[1] - f64::from(offset)).abs() < 0.001, "{blank}, {placement}");
                }
            }
        }
    }
}
