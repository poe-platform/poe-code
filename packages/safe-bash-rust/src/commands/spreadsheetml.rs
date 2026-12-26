use super::{WorkbookSheet, XmlElement, XmlNode, eval_ss_formula_cell_str, format_ss_number, xml, xlsx, xlsx_idx_to_col_ref};

pub(super) const NAMESPACE: &str = "urn:schemas-microsoft-com:office:spreadsheet";
const INVALID: &str = "ssconvert: invalid SpreadsheetML workbook\n";
const LIMIT: &str = "ssconvert: SpreadsheetML workbook exceeds input limit\n";

fn elements(element: &XmlElement) -> impl Iterator<Item = &XmlElement> {
    element.children.iter().filter_map(|node| if let XmlNode::Element(el) = node { Some(el) } else { None })
}

fn namespace<'a>(prefix: &str, element: &'a XmlElement, parents: &[&'a XmlElement]) -> Option<&'a str> {
    std::iter::once(element).chain(parents.iter().rev().copied()).find_map(|el| {
        el.attrs.iter().find(|(name, _)| if prefix.is_empty() { name == "xmlns" } else { name.strip_prefix("xmlns:") == Some(prefix) }).map(|(_, value)| value.as_str())
    })
}

fn named(element: &XmlElement, parents: &[&XmlElement], local: &str) -> bool {
    let (prefix, name) = element.tag.split_once(':').unwrap_or(("", &element.tag));
    name == local && namespace(prefix, element, parents) == Some(NAMESPACE)
}

fn attr<'a>(element: &'a XmlElement, parents: &[&'a XmlElement], local: &str) -> Option<&'a str> {
    element.attrs.iter().find_map(|(name, value)| {
        let (prefix, name) = name.split_once(':')?;
        (name == local && namespace(prefix, element, parents) == Some(NAMESPACE)).then_some(value.as_str())
    })
}

fn index(value: Option<&str>, next: usize) -> Result<usize, &'static str> {
    let index = match value { Some(value) => value.parse::<usize>().ok().and_then(|v| v.checked_sub(1)).ok_or(INVALID)?, None => next };
    if index < next { return Err(INVALID); }
    Ok(index)
}

fn spend(remaining: &mut usize, bytes: usize) -> Result<(), &'static str> {
    *remaining = remaining.checked_sub(bytes).ok_or(LIMIT)?;
    Ok(())
}

fn span(value: Option<&str>, start: usize, maximum: usize) -> Result<usize, &'static str> {
    let extra = value.unwrap_or("0").parse::<usize>().map_err(|_| INVALID)?;
    let size = extra.checked_add(1).ok_or(LIMIT)?;
    if size > maximum - start { return Err(LIMIT); }
    Ok(size)
}

fn axis(input: &str, current: usize, maximum: usize) -> Option<(usize, &str)> {
    let (coordinate, rest) = if let Some(relative) = input.strip_prefix('[') {
        let (offset, rest) = relative.split_once(']')?;
        (current.checked_add_signed(offset.parse().ok()?)?, rest)
    } else {
        let end = input.find(|c: char| !c.is_ascii_digit()).unwrap_or(input.len());
        if end == 0 { (current, input) } else { (input[..end].parse::<usize>().ok()?.checked_sub(1)?, &input[end..]) }
    };
    (coordinate < maximum).then_some((coordinate, rest))
}

fn formula(input: &str, row: usize, column: usize) -> Result<String, &'static str> {
    if input.len() > 8192 || input.bytes().filter(|b| b"()+-*/".contains(b)).take(96).count() >= 96 { return Err(LIMIT); }
    let mut rest = input.strip_prefix('=').ok_or(INVALID)?;
    let mut output = String::new();
    let mut quoted = false;
    let mut boundary = true;
    while let Some(c) = rest.chars().next() {
        if !quoted && boundary && c == 'R'
            && let Some((r, after_row)) = axis(&rest[1..], row, 1_048_576)
            && let Some(after_c) = after_row.strip_prefix('C')
            && let Some((col, after)) = axis(after_c, column, 16_384)
            && !after.starts_with(|c: char| c.is_alphanumeric() || c == '_')
        {
            if after_c.starts_with(|c: char| c.is_ascii_digit()) { output.push('$'); }
            output.push_str(&xlsx_idx_to_col_ref(col));
            if rest[1..].starts_with(|c: char| c.is_ascii_digit()) { output.push('$'); }
            output.push_str(&(r + 1).to_string());
            rest = after;
            boundary = false;
            continue;
        }
        if c == '"' { quoted = !quoted; }
        output.push(c);
        rest = &rest[c.len_utf8()..];
        boundary = !c.is_alphanumeric() && c != '_' && c != '.';
    }
    Ok(output)
}

fn parse(bytes: &[u8], remaining: &mut usize) -> Result<xml::Document, &'static str> {
    if bytes.len() > *remaining { return Err(LIMIT); }
    if !bytes.starts_with(&[0xff, 0xfe]) && !bytes.starts_with(&[0xfe, 0xff]) {
        let source = std::str::from_utf8(bytes).map_err(|_| INVALID)?;
        return xml::parse(source, Some("UTF-8"), None).map_err(|_| INVALID);
    }
    let mut decoder = xml::Decoder::default();
    let mut source = String::new();
    for part in bytes.chunks(4096) {
        let text = decoder.decode(part).map_err(|_| INVALID)?;
        spend(remaining, text.len())?;
        source.push_str(&text);
    }
    decoder.finish().map_err(|_| INVALID)?;
    xml::parse(&source, decoder.encoding, None).map_err(|_| INVALID)
}

pub(super) fn probe(bytes: &[u8], mut limit: usize) -> bool {
    let Ok(document) = parse(bytes, &mut limit) else { return false; };
    document.nodes.iter().find_map(|node| if let XmlNode::Element(el) = node { Some(el) } else { None })
        .is_some_and(|root| named(root, &[], "Workbook"))
}

pub(super) fn read(bytes: &[u8], mut remaining: usize, recalc: bool) -> Result<Vec<WorkbookSheet>, String> {
    let document = parse(bytes, &mut remaining)?;
    let root = document.nodes.iter().find_map(|node| if let XmlNode::Element(el) = node { Some(el) } else { None }).ok_or(INVALID)?;
    if !named(root, &[], "Workbook") { return Err(INVALID.into()); }
    let mut sheets = Vec::new();
    for worksheet in elements(root).filter(|el| named(el, &[root], "Worksheet")) {
        let name = attr(worksheet, &[root], "Name").ok_or(INVALID)?;
        spend(&mut remaining, std::mem::size_of::<WorkbookSheet>().saturating_add(name.len()))?;
        let mut sheet = WorkbookSheet { typed: None, name: name.into(), delimited: false, rows: Vec::new(), empty_text_cells: Vec::new() };
        spend(&mut remaining, std::mem::size_of::<xlsx::Sheet<String>>().saturating_add(name.len()))?;
        let mut typed = xlsx::typed_sheets(std::slice::from_ref(&sheet)).ok_or(LIMIT)?.pop().ok_or(INVALID)?;
        let mut merges = Vec::new();
        let mut formulas = Vec::new();
        let mut next_row = 0;
        for table in elements(worksheet).filter(|el| named(el, &[root, worksheet], "Table")) {
            for row in elements(table).filter(|el| named(el, &[root, worksheet, table], "Row")) {
                let r = index(attr(row, &[root, worksheet, table], "Index"), next_row)?;
                if r >= 1_048_576 { return Err(LIMIT.into()); }
                spend(&mut remaining, (r + 1 - sheet.rows.len()).saturating_mul(std::mem::size_of::<Vec<String>>()))?;
                sheet.rows.resize_with(r + 1, Vec::new);
                next_row = r + 1;
                let mut next_column = 0;
                for cell in elements(row).filter(|el| named(el, &[root, worksheet, table, row], "Cell")) {
                    let parents = [root, worksheet, table, row];
                    let c = index(attr(cell, &parents, "Index"), next_column)?;
                    if c >= 16_384 { return Err(LIMIT.into()); }
                    let width = span(attr(cell, &parents, "MergeAcross"), c, 16_384)?;
                    let height = span(attr(cell, &parents, "MergeDown"), r, 1_048_576)?;
                    if width > 1 || height > 1 {
                        spend(&mut remaining, std::mem::size_of::<[usize; 4]>())?;
                        merges.push([r, c, width, height]);
                    }
                    spend(&mut remaining, (c + 1 - sheet.rows[r].len()).saturating_mul(std::mem::size_of::<String>()))?;
                    sheet.rows[r].resize_with(c + 1, String::new);
                    next_column = c + width;
                    if let Some(data) = elements(cell).find(|el| named(el, &[root, worksheet, table, row, cell], "Data")) {
                        let mut value = String::new();
                        let mut pending = vec![data.children.iter()];
                        while let Some(children) = pending.last_mut() {
                            match children.next() {
                                Some(XmlNode::Text(text, _) | XmlNode::Cdata(text)) => { spend(&mut remaining, text.len())?; value.push_str(text); }
                                Some(XmlNode::Element(el)) => pending.push(el.children.iter()),
                                Some(XmlNode::Markup(_)) => {},
                                None => { pending.pop(); }
                            }
                        }
                        let original_length = value.len();
                        spend(&mut remaining, 256usize.saturating_add(value.len()))?;
                        let cell_value = match attr(data, &[root, worksheet, table, row, cell], "Type").unwrap_or("String") {
                            "Number" => { let n = value.trim().parse::<f64>().map_err(|_| INVALID)?; if !n.is_finite() { return Err(INVALID.into()); } value = format_ss_number(n); xlsx::Value::Number(n) }
                            "String" => { if value.is_empty() { spend(&mut remaining, std::mem::size_of::<(usize, usize)>())?; sheet.empty_text_cells.push((r, c)); } xlsx::Value::Text(value.clone()) }
                            "Boolean" => {
                                if value.eq_ignore_ascii_case("true") { value = "TRUE".into(); }
                                else if value.eq_ignore_ascii_case("false") { value = "FALSE".into(); }
                                else if value != "1" && value != "0" { return Err("ssconvert: invalid SpreadsheetML boolean\n".into()); }
                                if value == "1" || value == "0" { xlsx::Value::Number(if value == "1" { 1. } else { 0. }) }
                                else { xlsx::Value::Bool(value == "TRUE") }
                            }
                            "DateTime" => {
                                let (seconds, nanos, _) = crate::commands::coreutils::parse_absolute_date_spec(&value, None).map_err(|_| INVALID)?;
                                let base = crate::commands::coreutils::days_from_civil(1899, 12, 31) as f64;
                                let mut serial = seconds as f64 / 86400.0 - base + nanos as f64 / 86_400_000_000_000.0;
                                if serial >= 60.0 { serial += 1.0; }
                                value = format_ss_number(serial);
                                xlsx::Value::Number(serial)
                            }
                            "Error" => xlsx::Value::Error(value.clone()),
                            _ => return Err("ssconvert: unsupported SpreadsheetML cell type\n".into()),
                        };
                        if value.len() > original_length { spend(&mut remaining, value.len() - original_length)?; }
                        sheet.rows[r][c] = value;
                        typed.cells.insert((r, c), xlsx::TypedCell {
                            value: Some(cell_value), formula: None, openformula: None,
                            formula_display: None, format: None, value_format: None,
                            style: None, rich_text: None,
                        });
                    }
                    if let Some(expression) = attr(cell, &parents, "Formula") {
                        let expression = formula(expression, r, c)?;
                        spend(&mut remaining, expression.len().saturating_add(std::mem::size_of::<(usize, usize, String)>()))?;
                        formulas.push((r, c, expression));
                    }
                }
            }
        }
        if recalc {
            for _ in 0..4 {
                for (r, c, expression) in &formulas {
                    let value = eval_ss_formula_cell_str(expression, &sheet.rows).ok_or("ssconvert: unsupported SpreadsheetML formula\n")?;
                    if value.len() > sheet.rows[*r][*c].len() { spend(&mut remaining, value.len() - sheet.rows[*r][*c].len())?; }
                    sheet.rows[*r][*c] = value;
                }
            }
        }
        for (r, c, expression) in formulas {
            spend(&mut remaining, 256)?;
            let cell = typed.cells.entry((r, c)).or_insert_with(|| xlsx::TypedCell {
                value: None, formula: None,
                openformula: None, formula_display: None, format: None,
                value_format: None, style: None, rich_text: None,
            });
            cell.formula = Some(expression);
            if recalc {
                let value = &sheet.rows[r][c];
                spend(&mut remaining, value.len())?;
                cell.value = Some(if let Ok(number) = value.parse::<f64>() { xlsx::Value::Number(number) }
                    else if value == "TRUE" || value == "FALSE" { xlsx::Value::Bool(value == "TRUE") }
                    else if value.starts_with('#') { xlsx::Value::Error(value.clone()) }
                    else { xlsx::Value::Text(value.clone()) });
            }
        }
        typed.merges = merges;
        sheet.typed = Some(typed);
        sheets.push(sheet);
    }
    if sheets.is_empty() { return Err(INVALID.into()); }
    Ok(sheets)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn probe_requires_the_workbook_root_namespace() {
        let xml = format!(r#"<s:Workbook xmlns:s="{NAMESPACE}"><s:Worksheet s:Name="S"/></s:Workbook>"#);
        assert!(probe(xml.as_bytes(), 4096));
        assert!(!probe(xml.as_bytes(), 1));
        assert!(!probe(xml.replace(NAMESPACE, "foreign").as_bytes(), 4096));
        assert!(!probe(xml.replace("Workbook", "Other").as_bytes(), 4096));
        assert!(!probe(format!("text,{NAMESPACE}\n").as_bytes(), 4096));
    }

    #[test]
    fn caches_and_sparse_coordinates_survive_explicit_recalculation() {
        let xml = format!(r#"<Workbook xmlns="{NAMESPACE}" xmlns:s="{NAMESPACE}"><Worksheet s:Name="S"><Table><Row s:Index="3"><Cell><Data s:Type="Number">4</Data></Cell><Cell s:Formula="=RC[-1]+2"><Data s:Type="Number">99</Data></Cell><Cell><Data s:Type="String">=1+2</Data></Cell></Row></Table></Worksheet></Workbook>"#);
        let cached = read(xml.as_bytes(), 4096, false).unwrap();
        assert_eq!(cached[0].rows, [vec![], vec![], vec!["4", "99", "=1+2"]]);
        let calculated = read(xml.as_bytes(), 4096, true).unwrap();
        assert_eq!(calculated[0].rows[2], ["4", "6", "=1+2"]);
    }

    #[test]
    fn concatenation_is_evaluated_before_the_csv_exporter() {
        let xml = format!(r#"<Workbook xmlns="{NAMESPACE}" xmlns:s="{NAMESPACE}"><Worksheet s:Name="S"><Table><Row><Cell s:Formula="=&quot;A&quot;&amp;&quot;B&quot;"><Data s:Type="String">CACHE</Data></Cell><Cell s:Formula="=&quot;A&amp;B&quot;"><Data s:Type="String">CACHE</Data></Cell></Row></Table></Worksheet></Workbook>"#);
        let cached = read(xml.as_bytes(), 4096, false).unwrap();
        assert_eq!(cached[0].rows[0], ["CACHE", "CACHE"]);
        let calculated = read(xml.as_bytes(), 4096, true).unwrap();
        assert_eq!(calculated[0].rows[0], ["AB", "A&B"]);
        assert!(matches!(&calculated[0].typed.as_ref().unwrap().cells[&(0, 0)].value,
            Some(xlsx::Value::Text(value)) if value == "AB"));
    }

    #[test]
    fn rejects_expanded_sparse_storage_and_foreign_roots() {
        let xml = format!(r#"<Workbook xmlns="{NAMESPACE}" xmlns:s="{NAMESPACE}"><Worksheet s:Name="S"><Table><Row s:Index="1000"><Cell><Data s:Type="Number">4</Data></Cell></Row></Table></Worksheet></Workbook>"#);
        assert_eq!(read(xml.as_bytes(), 1024, false).err().unwrap(), LIMIT);
        assert_eq!(read(xml.replace(NAMESPACE, "foreign").as_bytes(), 4096, false).err().unwrap(), INVALID);
        assert!(read(&xml.as_bytes()[..xml.len()-3], 4096, false).is_err());
    }

    #[test]
    fn merge_coverage_stays_sparse_and_checks_both_axis_bounds() {
        let xml = format!(r#"<Workbook xmlns="{NAMESPACE}" xmlns:s="{NAMESPACE}"><Worksheet s:Name="S"><Table><Row><Cell s:MergeAcross="16383" s:MergeDown="1048575"><Data>Wide</Data></Cell></Row></Table></Worksheet></Workbook>"#);
        let sheets = read(xml.as_bytes(), 4096, false).unwrap();
        assert_eq!(sheets[0].rows, [vec!["Wide"]]);
        assert_eq!(sheets[0].typed.as_ref().unwrap().merges, [[0, 0, 16_384, 1_048_576]]);
        assert_eq!(read(xml.replace("16383", "16384").as_bytes(), 4096, false).err().unwrap(), LIMIT);
        assert_eq!(read(xml.replace("1048575", "1048576").as_bytes(), 4096, false).err().unwrap(), LIMIT);
    }
}
