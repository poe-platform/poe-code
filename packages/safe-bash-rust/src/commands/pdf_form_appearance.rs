use crate::commands::archive::pdf_reader::Tokens;
// Draw editable form text in the widget's local coordinate system.
use super::{
    Cursor, Value,
    pdf_form_font::{FormFont, standard_name},
    pdf_string,
};
const LIMIT: &str = "PDF output byte limit exceeded";
use std::fmt::Write;
pub(super) fn appearance(
    text: &str,
    w: f64,
    h: f64,
    border_inset: f64,
    da: &str,
    align: f64,
    flags: i32,
    max_len: Option<f64>,
    choices: Option<(&[(String, bool)], Option<usize>)>,
    limit: usize,
    resolve_font: impl FnOnce(&str, &str) -> Result<(FormFont, [f64; 256]), String>,
) -> Result<(String, String), String> {
    let mut font_name = "Helv".to_owned();
    let mut font = "Helvetica".to_owned();
    let mut size = 11.;
    let mut automatic = false;
    let mut color = String::new();
    let mut cursor = Cursor(da.as_bytes());
    let mut tokens = Tokens::new(da.len() + 1);
    let mut previous = std::collections::VecDeque::<Value>::new();
    while !cursor.0.is_empty() {
        let Some(v) = cursor.value(0, &mut tokens, false) else {
            break;
        };
        match v.word() {
            Some(b"Tf") if previous.len() >= 2 => {
                let i = previous.len() - 2;
                if let Some(name) = previous[i].word().and_then(|s| s.strip_prefix(b"/")) {
                    let decoded = pdf_string::name(name);
                    font_name.clone_from(&decoded);
                    font = standard_name(&decoded).to_owned();
                }
                if let Some(n) = previous[i + 1].number() {
                    automatic = n == 0.;
                    size = if n > 0. {
                        n
                    } else {
                        (h * 0.65).floor().clamp(6., 18.)
                    };
                }
            }
            Some(op @ (b"g" | b"rg" | b"k")) => {
                let n = match op {
                    b"g" => 1,
                    b"k" => 4,
                    _ => 3,
                };
                if previous.len() >= n
                    && let Some(nums) = previous
                        .iter()
                        .skip(previous.len() - n)
                        .map(Value::number)
                        .collect::<Option<Vec<_>>>()
                {
                    color = nums
                        .iter()
                        .map(ToString::to_string)
                        .collect::<Vec<_>>()
                        .join(" ")
                        + " "
                        + std::str::from_utf8(op).map_err(|_| LIMIT)?
                        + " ";
                }
            }
            _ => (),
        }
        if previous.len() == 4 {
            previous.pop_front();
        }
        previous.push_back(v);
    }
    let (encoding, widths) = resolve_font(&font_name, &font)?;
    // Tabs remain in field data but have no glyph or advance in text appearances.
    let advance = |ch: char| -> Result<f64, String> {
        if ch == '\t' {
            return Ok(0.);
        }
        Ok(widths[usize::from(encoding.encode(ch)?)] / 1000.)
    };
    if text.len() > limit {
        return Err(LIMIT.into());
    }
    let mask;
    let text = if flags & (1 << 13) != 0 {
        let count = text.encode_utf16().count();
        if count > limit {
            return Err(LIMIT.into());
        }
        mask = "*".repeat(count);
        &mask
    } else {
        text
    };
    if let Some((choices, top)) = choices {
        let leading = size * 1.2;
        let rows = ((h - 4.) / leading).floor().max(1.) as usize;
        let selected = choices.iter().position(|(_, selected)| *selected);
        let mut top = top
            .map(|top| top.min(choices.len().saturating_sub(1)))
            .unwrap_or_else(|| selected.unwrap_or(1).saturating_sub(1));
        if let Some(selected) = selected
            && (selected < top || selected >= top.saturating_add(rows))
        {
            top = selected.saturating_sub(1.min(rows - 1));
        }
        let width = (w - 4.).max(0.);
        let height = (h - 4.).max(0.);
        let color = if color.is_empty() {
            "0 g"
        } else {
            color.trim_end()
        };
        let mut out = format!("/Tx BMC q 2 2 {width} {height} re W n\n");
        for (row, (label, selected)) in choices.iter().skip(top).take(rows).enumerate() {
            let y = h - 2. - (row + 1) as f64 * leading;
            if *selected {
                writeln!(out, "q 0.75 g 2 {y} {width} {leading} re f Q").map_err(|_| LIMIT)?;
            }
            write!(
                out,
                "BT {color} /F1 {size} Tf 1 0 0 1 2 {} Tm <",
                y + size * 0.2
            )
            .map_err(|_| LIMIT)?;
            for ch in label.chars() {
                let byte = encoding.encode(ch)?;
                write!(out, "{byte:02x}").map_err(|_| LIMIT)?;
                if out.len() > limit {
                    return Err(LIMIT.into());
                }
            }
            out.push_str("> Tj ET\n");
            if out.len() > limit {
                return Err(LIMIT.into());
            }
        }
        out.push_str("Q EMC\n");
        return if out.len() <= limit {
            Ok((font, out))
        } else {
            Err(LIMIT.into())
        };
    }
    let fixed_size = !automatic;
    automatic = automatic && flags & ((1 << 12) | (1 << 24)) == 0 && !text.contains(['\r', '\n']);
    if automatic {
        let units = text
            .chars()
            .try_fold(0., |used, ch| -> Result<f64, String> {
                Ok(used + advance(ch)?)
            })?;
        size = (h * 0.65).floor().min(h - 4.).clamp(0., 18.);
        if units > 0. {
            size = size.min((w - 4.).max(0.) / units);
        }
    }
    let mut baseline = 4.;
    if fixed_size {
        let ascent = encoding.ascent * size;
        let descent = encoding.descent * size;
        // PDFtk centers the ascent and keeps descenders above the border when
        // the widget has enough headroom. Layout remains in the local frame.
        baseline = ((h - ascent) / 2.).max(border_inset);
        if baseline - border_inset < -descent {
            baseline = (border_inset - descent).min(baseline.max(h - border_inset - ascent));
        }
        baseline = (baseline * 10000.).round() / 10000.;
    }
    let width = |text: &str| -> Result<f64, String> {
        text.chars()
            .try_fold(0., |used, ch| Ok(used + advance(ch)?))
            .map(|units| units * size)
    };
    let mut out = format!("/Tx BMC q BT {color}/F1 {size} Tf ");
    let escape = |s: &str, out: &mut String| -> Result<(), String> {
        for ch in s.chars() {
            if ch == '\t' {
                continue;
            }
            let byte = encoding.encode(ch)?;
            let needed = if !(32..127).contains(&byte) {
                4
            } else if matches!(byte, b'(' | b')' | b'\\') {
                2
            } else {
                1
            };
            if needed > limit.saturating_sub(out.len()) {
                return Err(LIMIT.into());
            }
            if !(32..127).contains(&byte) {
                write!(out, "\\{byte:03o}").unwrap();
            } else {
                if matches!(byte, b'(' | b')' | b'\\') {
                    out.push('\\');
                }
                out.push(char::from(byte));
            }
        }
        Ok(())
    };
    if flags & (1 << 24) != 0
        && let Some(n) = max_len.filter(|n| *n > 0.)
        && !text.contains(['\r', '\n'])
    {
        let cell = w / n;
        for (i, ch) in text.chars().take(n.floor() as usize).enumerate() {
            if i != 0 {
                out.push(' ');
            }
            let x = format!(
                "{:.2}",
                i as f64 * cell
                    + ((cell - widths[usize::from(encoding.encode(ch)?)] * size / 1000.) / 2.)
                        .max(0.)
            )
            .parse::<f64>()
            .map_err(|_| LIMIT)?;
            write!(out, "1 0 0 1 {x} {baseline} Tm (").map_err(|_| LIMIT)?;
            escape(ch.encode_utf8(&mut [0; 4]), &mut out)?;
            out.push_str(") Tj");
            if out.len() > limit {
                return Err(LIMIT.into());
            }
        }
    } else if flags & (1 << 12) != 0 {
        let leading = ((encoding.bbox_top - encoding.bbox_bottom) * size * 10000.).round() / 10000.;
        let top = h - 2. * border_inset + border_inset.max(1.) - encoding.bbox_top * size;
        let mut remaining = Some(text);
        let mut last = 0.;
        let mut first = true;
        while let Some(text) = remaining {
            let (line, rest, width) =
                wrapped_line(text, (w - 4.).max(0.), |ch| Ok(advance(ch)? * size))?;
            let x = if align == 1. {
                ((w - width) / 2.).max(2.)
            } else if align == 2. {
                (w - width - 2.).max(2.)
            } else {
                2.
            };
            let y = if first {
                (top * 10000.).round() / 10000.
            } else {
                -leading
            };
            if !first {
                out.push(' ');
            }
            write!(out, "{} {y} Td (", x - last).map_err(|_| LIMIT)?;
            escape(line, &mut out)?;
            out.push_str(") Tj");
            if out.len() > limit {
                return Err(LIMIT.into());
            }
            last = x;
            first = false;
            remaining = rest;
        }
    } else {
        let mut remaining = Some(text);
        let mut lines = std::iter::from_fn(|| {
            let text = remaining.take()?;
            if let Some(end) = text.find(['\r', '\n']) {
                let separator = if text[end..].starts_with("\r\n") {
                    2
                } else {
                    1
                };
                remaining = Some(&text[end + separator..]);
                Some(&text[..end])
            } else {
                Some(text)
            }
        })
        .peekable();
        let mut last = 0.;
        let mut first = true;
        while let Some(line) = lines.next() {
            let width = if align == 1. || align == 2. {
                width(line)?
            } else {
                0.
            };
            let x = if align == 1. {
                ((w - width) / 2.).max(0.)
            } else if align == 2. {
                (w - width - 2.).max(0.)
            } else {
                2.
            };
            let x = (x * 100.).round() / 100.;
            let y = if first {
                if lines.peek().is_some() {
                    (h - 13.).round().max(4.)
                } else {
                    baseline
                }
            } else {
                -13.
            };
            if !first {
                out.push(' ');
            }
            write!(out, "{} {y} Td (", (100. * (x - last)).round() / 100.).map_err(|_| LIMIT)?;
            escape(line, &mut out)?;
            out.push_str(") Tj");
            if out.len() > limit {
                return Err(LIMIT.into());
            }
            last = x;
            first = false;
        }
    }
    out.push_str(" ET Q EMC\n");
    if out.len() > limit {
        return Err(LIMIT.into());
    }
    Ok((font, out))
}

pub(super) fn font_widths(font: &str) -> [f64; 256] {
    let row = match font {
        "Helvetica" | "Helvetica-Oblique" => 0,
        "Helvetica-Bold" | "Helvetica-BoldOblique" => 1,
        "Times-Roman" => 2,
        "Times-Bold" => 3,
        "Times-Italic" => 4,
        "Times-BoldItalic" => 5,
        "Symbol" => 6,
        "ZapfDingbats" => 7,
        s if s.starts_with("Courier") => return [600.; 256],
        _ => return [500.; 256],
    };
    super::pdf_copy::WIDTHS[row].map(f64::from)
}

// Return borrowed slices; only the last word boundary is retained while scanning.
fn wrapped_line(
    text: &str,
    width: f64,
    advance: impl Fn(char) -> Result<f64, String>,
) -> Result<(&str, Option<&str>, f64), String> {
    let mut used = 0.;
    let mut space = None;
    for (at, ch) in text.char_indices() {
        if ch == '\r' || ch == '\n' {
            let mut next = at + 1;
            if ch == '\r' && text.as_bytes().get(next) == Some(&b'\n') {
                next += 1;
            }
            return Ok((&text[..at], Some(&text[next..]), used));
        }
        if ch == ' ' {
            space = Some((at, used));
        }
        let glyph = advance(ch)?;
        if used + glyph > width && at > 0 {
            if let Some((end, before)) = space.filter(|(end, _)| *end > 0) {
                return Ok((&text[..end], Some(&text[end + 1..]), before));
            }
            return Ok((&text[..at], Some(&text[at..]), used));
        }
        used += glyph;
    }
    Ok((text, None, used))
}

#[cfg(test)]
mod tests {
    use super::{FormFont, appearance, font_widths};

    #[test]
    fn tabs_have_no_glyph_or_advance_in_text_appearances() {
        for flags in [0, 4096] {
            for align in [0., 1., 2.] {
                for da in ["/Helvetica 12 Tf", "/Helvetica 0 Tf"] {
                    let paint = |text: &str| {
                        appearance(
                            text,
                            40.,
                            70.,
                            1.,
                            da,
                            align,
                            flags,
                            None,
                            None,
                            4096,
                            |_, font| Ok((FormFont::standard(font), font_widths(font))),
                        )
                    };
                    for (text, control) in [
                        ("\tA\tB\t", "AB"),
                        ("A\tB C\tD E\tF", "AB CD EF"),
                        ("A\tB\r\nC\tD", "AB\r\nCD"),
                    ] {
                        assert_eq!(paint(text).unwrap(), paint(control).unwrap());
                    }
                    assert!(paint("A\t漢").unwrap_err().contains("cannot encode"));
                }
            }
        }
    }

    #[test]
    fn multiline_long_words_blank_lines_and_limits() {
        for text in ["WWWW\r\n\nWW", "WWWW\n\nWW", "WWWW\r\rWW"] {
            let (_, paint) = appearance(
                text,
                24.,
                70.,
                1.,
                "/Helvetica 10 Tf",
                0.,
                4096,
                None,
                None,
                4096,
                |_, font| Ok((FormFont::standard(font), font_widths(font))),
            )
            .unwrap();
            assert!(
                paint.contains(
                    "2 59.69 Td (WW) Tj 0 -11.56 Td (WW) Tj 0 -11.56 Td () Tj 0 -11.56 Td (WW) Tj"
                ),
                "{paint}"
            );
        }
        assert!(
            appearance(
                &"W".repeat(10000),
                200.,
                70.,
                1.,
                "/Helvetica 14 Tf",
                0.,
                4096,
                None,
                None,
                100,
                |_, font| Ok((FormFont::standard(font), font_widths(font))),
            )
            .is_err()
        );
        let (_, paint) = appearance(
            "WWWW",
            24.,
            70.,
            1.,
            "/Helvetica 10 Tf",
            0.,
            0,
            None,
            None,
            4096,
            |_, font| Ok((FormFont::standard(font), font_widths(font))),
        )
        .unwrap();
        assert!(paint.contains("2 31.41 Td (WWWW) Tj"));
    }

    #[test]
    fn multiline_uses_selected_font_and_measured_alignment() {
        let (_, paint) = appearance(
            "WWWW",
            24.,
            70.,
            1.,
            "/Courier 10 Tf",
            2.,
            4096,
            None,
            None,
            4096,
            |_, font| Ok((FormFont::standard(font), font_widths(font))),
        )
        .unwrap();
        assert!(
            paint.contains("4 60.95 Td (WWW) Tj 12 -10.55 Td (W) Tj"),
            "{paint}"
        );
        let text = "Wi".repeat(1000);
        let mut rest = Some(text.as_str());
        let mut result = String::new();
        while let Some(value) = rest {
            let (line, next, width) =
                super::wrapped_line(value, 20., |ch| Ok(if ch == 'W' { 9.44 } else { 2.22 }))
                    .unwrap();
            assert!(width <= 20.);
            result.push_str(line);
            rest = next;
        }
        assert_eq!(result, text);
    }

    #[test]
    fn multiline_wraps_words_and_starts_at_top() {
        let (_, paint) = appearance(
            "One two three four five six seven eight nine ten eleven twelve END",
            200.,
            70.,
            1.,
            "/Helvetica 14 Tf",
            0.,
            4096,
            None,
            None,
            4096,
            |_, font| Ok((FormFont::standard(font), font_widths(font))),
        )
        .unwrap();
        assert!(paint.contains("2 55.966 Td (One two three four five six) Tj 0 -16.184 Td (seven eight nine ten eleven) Tj 0 -16.184 Td (twelve END) Tj"), "{paint}");
    }

    #[test]
    fn automatic_size_fits_long_values() {
        for alignment in [0., 1., 2.] {
            let (_, paint) = appearance(
                "ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789 END",
                200.,
                70.,
                1.,
                "/Helv 0 Tf",
                alignment,
                0,
                None,
                None,
                1024,
                |_, font| Ok((FormFont::standard(font), font_widths(font))),
            )
            .unwrap();
            let size: f64 = paint
                .split("/F1 ")
                .nth(1)
                .unwrap()
                .split_whitespace()
                .next()
                .unwrap()
                .parse()
                .unwrap();
            assert!(size > 7. && size < 8., "{paint}");
            assert!(paint.contains(" 4 Td ("), "automatic baseline: {paint}");
        }
    }

    #[test]
    fn automatic_size_uses_selected_glyph_widths_and_preserves_explicit_size() {
        let size = |text: &str, da: &str| {
            let (_, paint) = appearance(
                text,
                40.,
                70.,
                1.,
                da,
                0.,
                0,
                None,
                None,
                1024,
                |_, font| Ok((FormFont::standard(font), font_widths(font))),
            )
            .unwrap();
            paint
                .split("/F1 ")
                .nth(1)
                .unwrap()
                .split_whitespace()
                .next()
                .unwrap()
                .parse::<f64>()
                .unwrap()
        };
        assert_eq!(size("", "/Helv 0 Tf"), 18.);
        assert_eq!(size("Hi", "/Helv 0 Tf"), 18.);
        assert_eq!(size("iiii", "/Helv 0 Tf"), 18.);
        assert!((size("WWWW", "/Helv 0 Tf") - 36. / (4. * 0.944)).abs() < 1e-10);
        assert_eq!(size("WWWW", "/Cour 0 Tf"), 15.);
        assert_eq!(size("WWWWWWWW", "/Helv 12 Tf"), 12.);
        assert!(size(&"W".repeat(100), "/Helv 0 Tf") < 1.);
        assert!(
            appearance(
                &"W".repeat(100),
                40.,
                70.,
                1.,
                "/Helv 0 Tf",
                0.,
                0,
                None,
                None,
                32,
                |_, font| Ok((FormFont::standard(font), font_widths(font))),
            )
            .is_err()
        );
    }

    #[test]
    fn text_appearance_uses_win_ansi_literal_bytes() {
        let (font, paint) = appearance(
            "Zoë (€)",
            120.,
            20.,
            1.,
            "",
            0.,
            0,
            None,
            None,
            1024,
            |_, font| Ok((FormFont::standard(font), font_widths(font))),
        )
        .unwrap();
        assert_eq!(font, "Helvetica");
        assert_eq!(
            paint,
            "/Tx BMC q BT /F1 11 Tf 2 6.051 Td (Zo\\353 \\(\\200\\)) Tj ET Q EMC\n"
        );
    }

    #[test]
    fn text_appearance_recognizes_all_pdf_line_separators() {
        for (text, expected) in [
            (
                "First\rSecond\rThird",
                "First) Tj 0 -16.184 Td (Second) Tj 0 -16.184 Td (Third",
            ),
            (
                "\rFirst\r\rSecond\r",
                ") Tj 0 -16.184 Td (First) Tj 0 -16.184 Td () Tj 0 -16.184 Td (Second) Tj 0 -16.184 Td (",
            ),
            (
                "\nFirst\n\nSecond\n",
                ") Tj 0 -16.184 Td (First) Tj 0 -16.184 Td () Tj 0 -16.184 Td (Second) Tj 0 -16.184 Td (",
            ),
            (
                "\r\nFirst\r\n\r\nSecond\r\n",
                ") Tj 0 -16.184 Td (First) Tj 0 -16.184 Td () Tj 0 -16.184 Td (Second) Tj 0 -16.184 Td (",
            ),
            (
                "\rFirst\r\nSecond\n\rThird\r",
                ") Tj 0 -16.184 Td (First) Tj 0 -16.184 Td (Second) Tj 0 -16.184 Td () Tj 0 -16.184 Td (Third) Tj 0 -16.184 Td (",
            ),
        ] {
            let (_, paint) = appearance(
                text,
                200.,
                100.,
                1.,
                "/Helvetica 14 Tf",
                0.,
                4096,
                None,
                None,
                4096,
                |_, font| Ok((FormFont::standard(font), font_widths(font))),
            )
            .unwrap();
            assert_eq!(
                paint,
                format!("/Tx BMC q BT /F1 14 Tf 2 85.966 Td ({expected}) Tj ET Q EMC\n"),
                "{text:?}"
            );
        }
    }

    #[test]
    fn list_appearance_scrolls_to_selected_rows_and_clips() {
        let choices = [
            ("offscreen".into(), false),
            ("Zoë".into(), true),
            ("last".into(), false),
        ];
        let (_, paint) = appearance(
            "",
            120.,
            20.,
            1.,
            "/Helv 10 Tf 0.2 g",
            0.,
            0,
            None,
            Some((&choices, Some(2))),
            1024,
            |_, font| Ok((FormFont::standard(font), font_widths(font))),
        )
        .unwrap();
        assert_eq!(
            paint,
            "/Tx BMC q 2 2 116 16 re W n\nq 0.75 g 2 6 116 12 re f Q\nBT 0.2 g /F1 10 Tf 1 0 0 1 2 8 Tm <5a6feb> Tj ET\nQ EMC\n"
        );
        assert!(
            appearance(
                "",
                120.,
                20.,
                1.,
                "/Helv 10 Tf",
                0.,
                0,
                None,
                Some((&choices, None)),
                32,
                |_, font| Ok((FormFont::standard(font), font_widths(font))),
            )
            .is_err()
        );
    }
}
