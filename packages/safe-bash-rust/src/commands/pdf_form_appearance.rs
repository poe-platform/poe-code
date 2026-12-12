// Draw editable form text in the widget's local coordinate system.
use super::{Cursor, Value, pdf_string};
use std::fmt::Write;
pub(super) fn appearance(
    text: &str,
    w: f64,
    h: f64,
    da: &str,
    align: f64,
    flags: i32,
    max_len: Option<f64>,
    choices: Option<(&[(String, bool)], Option<usize>)>,
    limit: usize,
) -> Option<(String, String)> {
    let mut font = "Helvetica".to_owned();
    let mut size = 11.;
    let mut automatic = false;
    let mut color = String::new();
    let mut cursor = Cursor(da.as_bytes());
    let mut tokens = da.len() + 1;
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
                    font = match decoded.as_str() {
                        "Helv" => "Helvetica",
                        "HeBo" => "Helvetica-Bold",
                        "HeOb" => "Helvetica-Oblique",
                        "HeBI" => "Helvetica-BoldOblique",
                        "Cour" => "Courier",
                        "CoBo" => "Courier-Bold",
                        "CoOb" => "Courier-Oblique",
                        "CoBI" => "Courier-BoldOblique",
                        "TiRo" => "Times-Roman",
                        "TiBo" => "Times-Bold",
                        "TiIt" => "Times-Italic",
                        "TiBI" => "Times-BoldItalic",
                        "Symb" => "Symbol",
                        "ZaDb" => "ZapfDingbats",
                        other => other,
                    }
                    .to_owned();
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
            Some(op @ (b"g" | b"G" | b"rg" | b"RG" | b"k" | b"K")) => {
                let n = match op {
                    b"g" | b"G" => 1,
                    b"k" | b"K" => 4,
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
                        + std::str::from_utf8(op).ok()?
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
    // Reject impossible output before measuring or allocating a password mask.
    if text.len() > limit {
        return None;
    }
    let mask;
    let text = if flags & (1 << 13) != 0 {
        mask = "*".repeat(text.encode_utf16().count());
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
                writeln!(out, "q 0.75 g 2 {y} {width} {leading} re f Q").ok()?;
            }
            write!(
                out,
                "BT {color} /F1 {size} Tf 1 0 0 1 2 {} Tm <",
                y + size * 0.2
            )
            .ok()?;
            for byte in super::pdf_render::win_ansi(label) {
                write!(out, "{byte:02x}").ok()?;
                if out.len() > limit {
                    return None;
                }
            }
            out.push_str("> Tj ET\n");
            if out.len() > limit {
                return None;
            }
        }
        out.push_str("Q EMC\n");
        return (out.len() <= limit).then_some((font, out));
    }
    automatic = automatic && flags & ((1 << 12) | (1 << 24)) == 0 && !text.contains('\n');
    let mut automatic_width = 0.;
    let row = match font.as_str() {
        "Helvetica" | "Helvetica-Oblique" => Some(0),
        "Helvetica-Bold" | "Helvetica-BoldOblique" => Some(1),
        "Times-Roman" => Some(2),
        "Times-Bold" => Some(3),
        "Times-Italic" => Some(4),
        "Times-BoldItalic" => Some(5),
        "Symbol" => Some(6),
        "ZapfDingbats" => Some(7),
        _ => None,
    };
    let advance = |ch: char| {
        let byte = super::pdf_render::win_ansi(ch.encode_utf8(&mut [0; 4]))[0];
        row.map_or(
            if font.starts_with("Courier") {
                600.
            } else {
                500.
            },
            |row| f64::from(super::pdf_copy::WIDTHS[row][usize::from(byte)]),
        ) / 1000.
    };
    if automatic {
        for ch in text.chars() {
            automatic_width += advance(ch);
        }
        size = (h * 0.65).floor().min(h - 4.).clamp(0., 18.);
        if automatic_width > 0. {
            size = size.min((w - 4.).max(0.) / automatic_width);
        }
    }
    let mut out = format!("/Tx BMC q BT {color}/F1 {size} Tf ");
    let escape = |s: &str, out: &mut String| {
        for character in s.chars() {
            if out.len().saturating_add(4) > limit {
                return None;
            }
            let byte = super::pdf_render::win_ansi(character.encode_utf8(&mut [0; 4]))[0];
            if !(32..127).contains(&byte) {
                write!(out, "\\{byte:03o}").unwrap();
                continue;
            }
            let ch = char::from(byte);
            if matches!(ch, '(' | ')' | '\\') {
                out.push('\\');
            }
            out.push(ch);
        }
        Some(())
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
            let x = format!("{:.2}", i as f64 * cell + ((cell - 6.) / 2.).max(1.))
                .parse::<f64>()
                .ok()?;
            write!(out, "1 0 0 1 {x} 4 Tm (").ok()?;
            escape(ch.encode_utf8(&mut [0; 4]), &mut out)?;
            out.push_str(") Tj");
            if out.len() > limit {
                return None;
            }
        }
    } else if flags & (1 << 12) != 0 {
        let leading = size + 2.;
        let mut remaining = Some(text);
        let mut last = 0.;
        let mut first = true;
        while let Some(text) = remaining {
            let (line, rest, width) = wrapped_line(text, (w - 4.).max(0.), |ch| advance(ch) * size);
            let x = if align == 1. {
                ((w - width) / 2.).max(2.)
            } else if align == 2. {
                (w - width - 2.).max(2.)
            } else {
                2.
            };
            let y = if first {
                (h - leading).round().max(4.)
            } else {
                -leading
            };
            if !first {
                out.push(' ');
            }
            write!(out, "{} {y} Td (", x - last).ok()?;
            escape(line, &mut out)?;
            out.push_str(") Tj");
            if out.len() > limit {
                return None;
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
            let width = if automatic {
                automatic_width * size
            } else {
                line.encode_utf16().count() as f64 * 6.
            };
            let x = if align == 1. {
                if automatic {
                    ((w - width) / 2.).max(2.)
                } else {
                    ((w - width) / 2.).round().max(2.)
                }
            } else if align == 2. {
                if automatic {
                    (w - width - 2.).max(2.)
                } else {
                    (w - width - 2.).round().max(2.)
                }
            } else {
                2.
            };
            let y = if first {
                if lines.peek().is_some() {
                    (h - 13.).round().max(4.)
                } else {
                    4.
                }
            } else {
                -13.
            };
            if !first {
                out.push(' ');
            }
            write!(out, "{} {y} Td (", x - last).ok()?;
            escape(line, &mut out)?;
            out.push_str(") Tj");
            if out.len() > limit {
                return None;
            }
            last = x;
            first = false;
        }
    }
    out.push_str(" ET Q EMC\n");
    (out.len() <= limit).then_some((font, out))
}

// Return borrowed slices; only the last word boundary is retained while scanning.
fn wrapped_line(
    text: &str,
    width: f64,
    advance: impl Fn(char) -> f64,
) -> (&str, Option<&str>, f64) {
    let mut used = 0.;
    let mut space = None;
    for (at, ch) in text.char_indices() {
        if ch == '\r' || ch == '\n' {
            let mut next = at + 1;
            if ch == '\r' && text.as_bytes().get(next) == Some(&b'\n') {
                next += 1;
            }
            return (&text[..at], Some(&text[next..]), used);
        }
        if ch == ' ' {
            space = Some((at, used));
        }
        let glyph = advance(ch);
        if used + glyph > width && at > 0 {
            if let Some((end, before)) = space.filter(|(end, _)| *end > 0) {
                return (&text[..end], Some(&text[end + 1..]), before);
            }
            return (&text[..at], Some(&text[at..]), used);
        }
        used += glyph;
    }
    (text, None, used)
}

#[cfg(test)]
mod tests {
    use super::appearance;

    #[test]
    fn multiline_long_words_blank_lines_and_limits() {
        for text in ["WWWW\r\n\nWW", "WWWW\n\nWW", "WWWW\r\rWW"] {
            let (_, paint) = appearance(
                text,
                24.,
                70.,
                "/Helvetica 10 Tf",
                0.,
                4096,
                None,
                None,
                4096,
            )
            .unwrap();
            assert!(
                paint.contains("2 58 Td (WW) Tj 0 -12 Td (WW) Tj 0 -12 Td () Tj 0 -12 Td (WW) Tj"),
                "{paint}"
            );
        }
        assert!(
            appearance(
                &"W".repeat(10000),
                200.,
                70.,
                "/Helvetica 14 Tf",
                0.,
                4096,
                None,
                None,
                100
            )
            .is_none()
        );
        let (_, paint) = appearance(
            "WWWW",
            24.,
            70.,
            "/Helvetica 10 Tf",
            0.,
            0,
            None,
            None,
            4096,
        )
        .unwrap();
        assert!(paint.contains("2 4 Td (WWWW) Tj"));
    }

    #[test]
    fn multiline_uses_selected_font_and_measured_alignment() {
        let (_, paint) = appearance(
            "WWWW",
            24.,
            70.,
            "/Courier 10 Tf",
            2.,
            4096,
            None,
            None,
            4096,
        )
        .unwrap();
        assert!(
            paint.contains("4 58 Td (WWW) Tj 12 -12 Td (W) Tj"),
            "{paint}"
        );
        let text = "Wi".repeat(1000);
        let mut rest = Some(text.as_str());
        let mut result = String::new();
        while let Some(value) = rest {
            let (line, next, width) =
                super::wrapped_line(value, 20., |ch| if ch == 'W' { 9.44 } else { 2.22 });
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
            "/Helvetica 14 Tf",
            0.,
            4096,
            None,
            None,
            4096,
        )
        .unwrap();
        assert!(paint.contains("2 54 Td (One two three four five six) Tj 0 -16 Td (seven eight nine ten eleven) Tj 0 -16 Td (twelve END) Tj"), "{paint}");
    }

    #[test]
    fn automatic_size_fits_long_values() {
        for alignment in [0., 1., 2.] {
            let (_, paint) = appearance(
                "ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789 END",
                200.,
                70.,
                "/Helv 0 Tf",
                alignment,
                0,
                None,
                None,
                1024,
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
        }
    }

    #[test]
    fn automatic_size_uses_selected_glyph_widths_and_preserves_explicit_size() {
        let size = |text: &str, da: &str| {
            let (_, paint) = appearance(text, 40., 70., da, 0., 0, None, None, 1024).unwrap();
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
                "/Helv 0 Tf",
                0.,
                0,
                None,
                None,
                32
            )
            .is_none()
        );
    }

    #[test]
    fn text_appearance_uses_win_ansi_literal_bytes() {
        let (font, paint) = appearance("Zoë (€)", 120., 20., "", 0., 0, None, None, 1024).unwrap();
        assert_eq!(font, "Helvetica");
        assert_eq!(
            paint,
            "/Tx BMC q BT /F1 11 Tf 2 4 Td (Zo\\353 \\(\\200\\)) Tj ET Q EMC\n"
        );
    }

    #[test]
    fn text_appearance_recognizes_all_pdf_line_separators() {
        for (text, expected) in [
            (
                "First\rSecond\rThird",
                "First) Tj 0 -16 Td (Second) Tj 0 -16 Td (Third",
            ),
            (
                "\rFirst\r\rSecond\r",
                ") Tj 0 -16 Td (First) Tj 0 -16 Td () Tj 0 -16 Td (Second) Tj 0 -16 Td (",
            ),
            (
                "\nFirst\n\nSecond\n",
                ") Tj 0 -16 Td (First) Tj 0 -16 Td () Tj 0 -16 Td (Second) Tj 0 -16 Td (",
            ),
            (
                "\r\nFirst\r\n\r\nSecond\r\n",
                ") Tj 0 -16 Td (First) Tj 0 -16 Td () Tj 0 -16 Td (Second) Tj 0 -16 Td (",
            ),
            (
                "\rFirst\r\nSecond\n\rThird\r",
                ") Tj 0 -16 Td (First) Tj 0 -16 Td (Second) Tj 0 -16 Td () Tj 0 -16 Td (Third) Tj 0 -16 Td (",
            ),
        ] {
            let (_, paint) = appearance(
                text,
                200.,
                100.,
                "/Helvetica 14 Tf",
                0.,
                4096,
                None,
                None,
                4096,
            )
            .unwrap();
            assert_eq!(
                paint,
                format!("/Tx BMC q BT /F1 14 Tf 2 84 Td ({expected}) Tj ET Q EMC\n"),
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
            "/Helv 10 Tf 0.2 g",
            0.,
            0,
            None,
            Some((&choices, Some(2))),
            1024,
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
                "/Helv 10 Tf",
                0.,
                0,
                None,
                Some((&choices, None)),
                32
            )
            .is_none()
        );
    }
}
