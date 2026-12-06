//! Excel header/footer controls, ported from Poe Code's xlsx-ast metadata
//! parser. The caller supplies stable fields for the print job; expansions are
//! literal text and never interpreted as another control sequence. Default
//! alignment, font resets and case-insensitive controls follow LibreOffice
//! sc/source/filter/oox/pagesettings.cxx (MPL-2.0, LICENSE.LibreOffice).
use super::{Style, xlsx_import::colors::Palette};

pub struct PrintHeaderFields<'a> {
    pub page: i64,
    pub pages: usize,
    pub sheet: &'a str,
    pub file: &'a str,
    pub path: &'a str,
    pub date: &'a str,
    pub time: &'a str,
}
pub struct PrintHeaderRun {
    /// A picture placeholder; `text` is empty and the section selects its VML slot.
    pub image: bool,
    pub text: String,
    pub style: Style,
}

// Section selectors are controls only outside quoted font names and escaped
// ampersands. Return byte positions so untouched Excel controls remain exact.
fn next_section(
    source: &str,
    mut at: usize,
    replacement: bool,
) -> Result<Option<(usize, usize)>, String> {
    while at < source.len() {
        let Some(offset) = source[at..].find('&') else {
            break;
        };
        at += offset;
        let Some(code) = source[at + 1..].chars().next() else {
            if replacement {
                return Err("Escape a literal header/footer ampersand as &&".into());
            }
            break;
        };
        match code.to_ascii_uppercase() {
            'L' => return Ok(Some((at, 0))),
            'C' => return Ok(Some((at, 1))),
            'R' => return Ok(Some((at, 2))),
            '"' => {
                if let Some(end) = source[at + 2..].find('"') {
                    at += end + 3;
                    continue;
                }
                if replacement {
                    return Err("Close the header/footer font control".into());
                }
            }
            _ => {}
        }
        at += 1 + code.len_utf8();
    }
    Ok(None)
}

/// Replace selected left/center/right header or footer contents in one pass.
/// `None` retains a section; an empty replacement clears it. Replacements use
/// Excel's existing header/footer control syntax, without section selectors.
/// Other sections retain their exact controls, including pictures and fields.
/// Malformed literal controls are escaped so newly added text cannot complete them.
pub fn replace_print_header_sections(
    source: &str,
    replacements: [Option<&str>; 3],
    mut limit: usize,
) -> Result<String, String> {
    pay(&mut limit, source.len().saturating_mul(2))?;
    if replacements.iter().all(Option::is_none) {
        return Ok(source.into());
    }
    for replacement in replacements.into_iter().flatten() {
        pay(
            &mut limit,
            replacement.len().saturating_mul(2).saturating_add(2),
        )?;
        if next_section(replacement, 0, true)?.is_some() {
            return Err("A header/footer section cannot contain another section selector".into());
        }
    }
    let mut result = String::new();
    let mut inserted = [false; 3];
    let mut section = 1;
    let mut start = 0;
    loop {
        let next = next_section(source, start, false)?;
        let end = next.map_or(source.len(), |(at, _)| at);
        if let Some(replacement) = replacements[section] {
            if !inserted[section] {
                result.push_str(replacement);
                inserted[section] = true;
            }
        } else {
            let fragment = &source[start..end];
            let mut at = 0;
            while let Some(offset) = fragment[at..].find('&') {
                let control = at + offset;
                result.push_str(&fragment[at..control]);
                let Some(code) = fragment[control + 1..].chars().next() else {
                    result.push_str("&&");
                    at = fragment.len();
                    break;
                };
                at = control + 1 + code.len_utf8();
                if code == '"' {
                    if let Some(end) = fragment[at..].find('"') {
                        at += end + 1;
                    } else {
                        result.push('&');
                    }
                }
                result.push_str(&fragment[control..at]);
            }
            result.push_str(&fragment[at..]);
        }
        let Some((at, next)) = next else {
            break;
        };
        // Keep even empty selectors: switching sections resets font state.
        result.push_str(&source[at..at + 2]);
        section = next;
        start = at + 2;
    }
    for (section, replacement) in replacements.into_iter().enumerate() {
        if let Some(replacement) = replacement.filter(|_| !inserted[section]) {
            result.push('&');
            result.push(['L', 'C', 'R'][section]);
            result.push_str(replacement);
        }
    }
    Ok(result)
}

fn pay(work: &mut usize, bytes: usize) -> Result<(), String> {
    *work = work
        .checked_sub(bytes)
        .ok_or("Print header/footer exceeds limit")?;
    Ok(())
}
fn set(properties: &mut Vec<(&'static str, String)>, key: &'static str, value: String) {
    if let Some((_, old)) = properties.iter_mut().find(|(k, _)| *k == key) {
        *old = value;
    } else {
        properties.push((key, value));
    }
}
fn flush(
    text: &mut String,
    style: &Style,
    out: &mut Vec<PrintHeaderRun>,
    work: &mut usize,
) -> Result<(), String> {
    if text.is_empty() {
        return Ok(());
    }
    if let Some(last) = out
        .last_mut()
        .filter(|last| !last.image && last.style == *style)
    {
        last.text.push_str(text);
        text.clear();
    } else {
        pay(work, style.retained_bytes().saturating_add(128))?;
        out.push(PrintHeaderRun {
            image: false,
            text: std::mem::take(text),
            style: style.clone(),
        });
    }
    Ok(())
}
/// Return left, center and right runs using the workbook's existing style type.
/// Font state is independent for each section. Invalid controls remain literal;
/// picture controls remain structural runs resolved against the sheet's VML.
pub fn print_header_runs(
    source: &str,
    fields: &PrintHeaderFields<'_>,
    default_style: &Style,
    theme: Option<&str>,
    mut limit: usize,
) -> Result<[Vec<PrintHeaderRun>; 3], String> {
    pay(
        &mut limit,
        source
            .len()
            .saturating_mul(8)
            .saturating_add(default_style.retained_bytes().saturating_mul(3)),
    )?;
    let mut styles = std::array::from_fn::<_, 3, _>(|_| default_style.clone());
    let mut out = std::array::from_fn::<_, 3, _>(|_| Vec::new());
    let mut current = 1;
    let mut literal = String::new();
    let mut palette = None;
    let mut at = 0;
    while at < source.len() {
        if source.as_bytes()[at] != b'&' {
            let end = source[at..].find('&').map_or(source.len(), |n| at + n);
            pay(&mut limit, end - at)?;
            literal.push_str(&source[at..end]);
            at = end;
            continue;
        }
        at += 1;
        let Some(code) = source[at..].chars().next() else {
            literal.push('&');
            break;
        };
        at += code.len_utf8();
        match code.to_ascii_uppercase() {
            'L' | 'C' | 'R' => {
                flush(
                    &mut literal,
                    &styles[current],
                    &mut out[current],
                    &mut limit,
                )?;
                let next = match code.to_ascii_uppercase() {
                    'L' => 0,
                    'C' => 1,
                    _ => 2,
                };
                if next != current {
                    pay(&mut limit, default_style.retained_bytes())?;
                    styles[next] = default_style.clone();
                }
                current = next;
            }
            '&' => literal.push('&'),
            'P' | 'N' | 'A' | 'F' | 'Z' | 'D' | 'T' => {
                let number;
                let value = match code.to_ascii_uppercase() {
                    'P' => {
                        let start = at;
                        if matches!(source.as_bytes().get(at), Some(b'+' | b'-')) {
                            let mut end = at + 1;
                            while source.as_bytes().get(end).is_some_and(u8::is_ascii_digit) {
                                end += 1;
                            }
                            if end > at + 1 {
                                at = end;
                            }
                        }
                        let offset = if at == start {
                            0
                        } else {
                            source[start..at]
                                .parse::<i64>()
                                .map_err(|_| "Invalid header/footer page offset")?
                        };
                        number = fields
                            .page
                            .checked_add(offset)
                            .ok_or("Header/footer page number exceeds limit")?
                            .to_string();
                        number.as_str()
                    }
                    'N' => {
                        number = fields.pages.to_string();
                        number.as_str()
                    }
                    'A' => fields.sheet,
                    'F' => fields.file,
                    'Z' => fields.path,
                    'D' => fields.date,
                    _ => fields.time,
                };
                pay(&mut limit, value.len())?;
                literal.push_str(value);
            }
            '"' if source[at..].contains('"') => {
                flush(
                    &mut literal,
                    &styles[current],
                    &mut out[current],
                    &mut limit,
                )?;
                let end = at + source[at..].find('"').unwrap();
                let (family, face) = source[at..end]
                    .split_once(',')
                    .unwrap_or((&source[at..end], ""));
                if !family.is_empty() {
                    styles[current].family = if family == "-" {
                        default_style.family.clone()
                    } else {
                        family.into()
                    };
                }
                if face != "-" {
                    let face = face.to_ascii_lowercase();
                    set(
                        &mut styles[current].font,
                        "Bold",
                        u8::from(face.contains("bold")).to_string(),
                    );
                    set(
                        &mut styles[current].font,
                        "Italic",
                        u8::from(face.contains("italic")).to_string(),
                    );
                }
                at = end + 1;
            }
            '0'..='9' => {
                let start = at - 1;
                while source.as_bytes().get(at).is_some_and(u8::is_ascii_digit) {
                    at += 1;
                }
                if let Ok(size @ 1..=409) = source[start..at].parse::<u16>() {
                    flush(
                        &mut literal,
                        &styles[current],
                        &mut out[current],
                        &mut limit,
                    )?;
                    set(&mut styles[current].font, "Unit", size.to_string());
                } else {
                    literal.push('&');
                    literal.push_str(&source[start..at]);
                }
            }
            'B' | 'I' | 'U' | 'E' | 'S' | 'X' | 'Y' | 'O' | 'H' => {
                flush(
                    &mut literal,
                    &styles[current],
                    &mut out[current],
                    &mut limit,
                )?;
                let (key, on) = match code.to_ascii_uppercase() {
                    'B' => ("Bold", "1"),
                    'I' => ("Italic", "1"),
                    'U' => ("Underline", "1"),
                    'E' => ("Underline", "2"),
                    'S' => ("StrikeThrough", "1"),
                    'X' => ("Script", "1"),
                    'Y' => ("Script", "-1"),
                    'O' => ("Outline", "1"),
                    _ => ("Shadow", "1"),
                };
                let enabled = styles[current]
                    .font
                    .iter()
                    .any(|(k, v)| *k == key && v == on);
                set(
                    &mut styles[current].font,
                    key,
                    if enabled { "0" } else { on }.into(),
                );
            }
            'K' => {
                let token = source.get(at..at + 6).unwrap_or("");
                let bytes = token.as_bytes();
                let rgb = bytes.len() == 6 && bytes.iter().all(u8::is_ascii_hexdigit);
                let themed = bytes.len() == 6
                    && bytes[..2].iter().all(u8::is_ascii_digit)
                    && matches!(bytes[2], b'+' | b'-')
                    && bytes[3..].iter().all(u8::is_ascii_digit);
                if rgb || themed {
                    flush(
                        &mut literal,
                        &styles[current],
                        &mut out[current],
                        &mut limit,
                    )?;
                    let color = if rgb {
                        format!("FF{}", token.to_ascii_uppercase())
                    } else {
                        if palette.is_none() {
                            let nodes = theme
                                .map(|s| super::drawings::parse(s, &mut limit))
                                .transpose()?
                                .unwrap_or_default();
                            palette = Some(Palette::read(&nodes, &[], &mut limit)?);
                        }
                        palette
                            .as_ref()
                            .unwrap()
                            .theme_color(
                                token[..2].parse().unwrap(),
                                token[2..].parse::<f64>().unwrap() / 100.,
                            )
                            .unwrap_or_else(|| "FF000000".into())
                    };
                    set(&mut styles[current].attributes, "Fore", color);
                    at += 6;
                } else {
                    literal.push_str("&K");
                }
            }
            'G' => {
                flush(
                    &mut literal,
                    &styles[current],
                    &mut out[current],
                    &mut limit,
                )?;
                pay(
                    &mut limit,
                    styles[current].retained_bytes().saturating_add(128),
                )?;
                out[current].push(PrintHeaderRun {
                    image: true,
                    text: String::new(),
                    style: styles[current].clone(),
                });
            }
            _ => {
                literal.push('&');
                literal.push(code);
            }
        }
    }
    flush(
        &mut literal,
        &styles[current],
        &mut out[current],
        &mut limit,
    )?;
    Ok(out)
}

#[cfg(test)]
mod editing_tests {
    use super::*;

    #[test]
    fn editing_other_sections_keeps_malformed_imported_controls_literal() {
        let fields = PrintHeaderFields {
            page: 7,
            pages: 12,
            sheet: "Sheet1",
            file: "Report.xlsx",
            path: "/",
            date: "2026-12-06",
            time: "15:00",
        };
        for source in [
            "Center &",
            "&\"unfinished",
            "&\"unfinished&Rright",
            "&&\"literal &",
            "&\"Valid,Bold\"bold &\"unfinished",
        ] {
            assert_eq!(
                replace_print_header_sections(source, [None; 3], 100_000).unwrap(),
                source
            );
            let original =
                print_header_runs(source, &fields, &Style::default(), None, 100_000).unwrap();
            let changed = replace_print_header_sections(
                source,
                [Some("&\"Arial,Bold\"Left"), None, None],
                100_000,
            )
            .unwrap();
            let rendered =
                print_header_runs(&changed, &fields, &Style::default(), None, 100_000).unwrap();
            assert_eq!(
                rendered[0]
                    .iter()
                    .map(|r| r.text.as_str())
                    .collect::<String>(),
                "Left",
                "{source}"
            );
            for side in [1, 2] {
                assert_eq!(rendered[side].len(), original[side].len(), "{source}");
                for (a, b) in rendered[side].iter().zip(&original[side]) {
                    assert_eq!(a.text, b.text, "{source}");
                    assert_eq!(a.image, b.image);
                    assert!(a.style == b.style, "{source}");
                }
            }
        }
    }

    #[test]
    fn replacing_a_section_keeps_other_fields_pictures_and_font_resets() {
        let source = r#"Title&L&BLeft&C&"Times &L,Italic"Old center&LAfter&R&G&T"#;
        let changed =
            replace_print_header_sections(source, [None, Some("Report &P/&N"), None], 100_000)
                .unwrap();
        let fields = PrintHeaderFields {
            page: 7,
            pages: 12,
            sheet: "Sheet1",
            file: "Report.xlsx",
            path: "/",
            date: "2026-12-06",
            time: "15:00",
        };
        let normal = Style::default();
        let original = print_header_runs(source, &fields, &normal, None, 100_000).unwrap();
        let rendered = print_header_runs(&changed, &fields, &normal, None, 100_000).unwrap();
        assert_eq!(
            rendered[1]
                .iter()
                .map(|r| r.text.as_str())
                .collect::<String>(),
            "Report 7/12"
        );
        for side in [0, 2] {
            assert_eq!(rendered[side].len(), original[side].len());
            for (a, b) in rendered[side].iter().zip(&original[side]) {
                assert_eq!(a.text, b.text);
                assert_eq!(a.image, b.image);
                assert!(a.style == b.style);
            }
        }
        assert!(changed.contains("&L&BLeft&C&LAfter&R&G&T"));
        assert_eq!(
            replace_print_header_sections(source, [None; 3], 100_000).unwrap(),
            source
        );
    }

    #[test]
    fn section_edits_respect_quoted_fonts_escaped_controls_and_empty_sections() {
        let source = r#"&&L literal &"A &R font,Bold"label&lleft&r旧い"#;
        let changed =
            replace_print_header_sections(source, [None, None, Some("新しい &&R")], 100_000)
                .unwrap();
        assert_eq!(
            changed,
            r#"&&L literal &"A &R font,Bold"label&lleft&r新しい &&R"#
        );
        assert_eq!(
            replace_print_header_sections("Center", [Some("Left"), None, Some("Right")], 100_000)
                .unwrap(),
            "Center&LLeft&RRight"
        );
        assert_eq!(
            replace_print_header_sections("&LOne&CText&LTwo", [Some(""), None, None], 100_000)
                .unwrap(),
            "&L&CText&L"
        );
        assert!(
            replace_print_header_sections("Text", [Some("&ROther section"), None, None], 100_000)
                .is_err()
        );
        assert!(
            replace_print_header_sections("Text", [None, Some("&lOther section"), None], 100_000)
                .is_err()
        );
        assert!(
            replace_print_header_sections(
                "&LLeft&RRight",
                [Some("Trailing &"), None, None],
                100_000
            )
            .is_err()
        );
        assert!(
            replace_print_header_sections(
                "&LLeft&RRight",
                [Some("&\"Unclosed font"), None, None],
                100_000
            )
            .is_err()
        );
        assert!(replace_print_header_sections("Text", [Some("too large"), None, None], 1).is_err());
    }
}
